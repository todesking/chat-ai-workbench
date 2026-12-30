import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ThreadPosition } from "./thread-position.ts";
import { keepMessageInPlace, useScrollToEnd } from "./use-scroll-to-end.ts";

// jsdom has no layout: the messages are laid out one below the other with
// these heights, in a view of `view` high at the top of the page.
let heights: Record<string, number>;
let view: number;
let top: number;
let resized: () => void;

const contentHeight = () =>
	Math.max(
		view,
		Object.values(heights).reduce((sum, height) => sum + height, 0),
	);

function startOf(id: string): number {
	let start = 0;
	for (const [other, height] of Object.entries(heights)) {
		if (other === id) break;
		start += height;
	}
	return start;
}

beforeEach(() => {
	heights = { q1: 100, a1: 1000, q2: 100, a2: 1000 };
	view = 400;
	top = 0;
	vi.spyOn(Element.prototype, "clientHeight", "get").mockImplementation(
		() => view,
	);
	vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(
		contentHeight,
	);
	const readTop = () => Math.min(top, contentHeight() - view);
	vi.spyOn(Element.prototype, "scrollTop", "get").mockImplementation(readTop);
	vi.spyOn(Element.prototype, "scrollTop", "set").mockImplementation(
		(value) => {
			top = Math.max(0, Math.min(value, contentHeight() - view));
		},
	);
	vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
		function (this: Element) {
			const id = this.getAttribute("data-message-id");
			return id === null
				? new DOMRect(0, 0, 600, view)
				: new DOMRect(0, startOf(id) - readTop(), 600, heights[id]);
		},
	);
	vi.stubGlobal(
		"ResizeObserver",
		class {
			constructor(callback: () => void) {
				resized = callback;
			}
			observe() {}
			disconnect() {}
		},
	);
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

type Props = {
	content?: string;
	fresh?: boolean;
	restore?: ThreadPosition;
	openAt?: string;
	opened?: number;
};

function Thread({ content, fresh = true, restore, openAt, opened }: Props) {
	const ids = Object.keys(heights);
	const end = useScrollToEnd(
		ids.length,
		content,
		true,
		fresh,
		restore,
		openAt,
		opened,
	);
	return (
		<section style={{ overflowY: "auto" }}>
			{ids.map((id) => (
				<article key={id} data-message-id={id} />
			))}
			<div ref={end.ref} />
		</section>
	);
}

function open(props: Props) {
	const { container, rerender } = render(<Thread {...props} />);
	const scroller = container.querySelector("section");
	if (scroller === null) throw new Error("No thread");
	return {
		scroller,
		update: (next: Props) => rerender(<Thread {...props} {...next} />),
		scrollEvent: () => act(() => scroller.dispatchEvent(new Event("scroll"))),
	};
}

describe("a position being kept", () => {
	it("is given up when something else scrolls the thread", () => {
		const thread = open({ openAt: "a2" });
		expect(top).toBe(1200);
		top = 300;
		thread.scrollEvent();
		heights.a2 = 1200;
		thread.update({ content: "more" });
		resized();
		expect(top).toBe(300);
	});

	it.each([
		["the text streams in", (update: () => void) => update()],
		["the content changes size", () => resized()],
	])("is given up when %s before the event of such a scroll", (_, change) => {
		const thread = open({ openAt: "a2" });
		top = 300;
		heights.a2 = 1200;
		change(() => thread.update({ content: "more" }));
		thread.scrollEvent();
		resized();
		expect(top).toBe(300);
	});

	it("does not come back with the messages of a refetch after such a scroll", () => {
		const thread = open({ openAt: "q2", fresh: false });
		top = 300;
		thread.update({ openAt: "a2", fresh: true });
		expect(top).toBe(300);
	});

	it("stays when the browser keeps the content in view in place", () => {
		const thread = open({ openAt: "a2" });
		heights.a1 = 1500;
		top += 500;
		thread.scrollEvent();
		heights.a1 = 1600;
		resized();
		expect(top).toBe(1800);
	});

	it("stays when the content is cut short for a while", () => {
		const thread = open({ openAt: "a2" });
		heights.a2 = 50;
		top = contentHeight() - view;
		thread.scrollEvent();
		heights.a2 = 1000;
		resized();
		expect(top).toBe(1200);
	});

	it("stays when the view changes size", () => {
		const thread = open({ openAt: "a2" });
		view = 300;
		top = 960;
		thread.scrollEvent();
		resized();
		expect(top).toBe(1200);
	});
});

describe("messages added to an opened thread", () => {
	const add = () => {
		heights = { ...heights, q3: 100, a3: 1000 };
	};
	const restore = { atEnd: false, messageId: "a1", offset: -50 } as const;

	it("leave a restored position until the refetch is done", () => {
		const thread = open({ restore, fresh: false });
		expect(top).toBe(150);
		add();
		thread.update({ fresh: true });
		expect(top).toBe(150);
		heights = { ...heights, q4: 100 };
		thread.update({ fresh: true });
		expect(top).toBe(contentHeight() - view);
	});

	it("leave a message the page has scrolled to", () => {
		const thread = open({ fresh: false });
		const hit = thread.scroller.querySelectorAll("article")[1];
		if (hit === undefined) throw new Error("No message");
		keepMessageInPlace(hit);
		expect(top).toBe(100);
		add();
		thread.update({ fresh: true });
		expect(top).toBe(100);
	});

	it("bring the end when the user has touched the thread", () => {
		const thread = open({ restore, fresh: false });
		act(() => thread.scroller.dispatchEvent(new Event("pointerdown")));
		add();
		thread.update({ fresh: true });
		expect(top).toBe(contentHeight() - view);
	});

	it("bring the new end when the thread was left at its end", () => {
		const thread = open({ restore: { atEnd: true }, fresh: false });
		add();
		thread.update({ fresh: true });
		expect(top).toBe(contentHeight() - view);
	});
});

describe("another thread opened in place of the one shown", () => {
	const replace = () => {
		heights = { q3: 1000, a3: 100, q4: 100, a4: 100 };
	};

	it("is shown at its end and followed, once, with as many messages", () => {
		const thread = open({ opened: 1 });
		const scrollUp = () => {
			top = 300;
			thread.scrollEvent();
		};
		scrollUp();
		replace();
		thread.update({ opened: 2 });
		expect(top).toBe(900);
		heights.a4 = 600;
		thread.update({ opened: 2, content: "more" });
		expect(top).toBe(1400);

		scrollUp();
		thread.update({ opened: 2, content: "still more" });
		expect(top).toBe(300);
	});

	it("does not take over a position being kept", () => {
		const thread = open({ opened: 1, fresh: false });
		const hit = thread.scroller.querySelectorAll("article")[1];
		if (hit === undefined) throw new Error("No message");
		keepMessageInPlace(hit);
		// Also shown in the other one.
		heights = { q3: 1000, a1: 1000 };
		thread.update({ opened: 2, fresh: false });
		expect(top).toBe(contentHeight() - view);
	});
});
