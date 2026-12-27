import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useScrollToEnd } from "./use-scroll-to-end.ts";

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
	openAt?: string;
};

function Thread({ content, openAt }: Props) {
	const ids = Object.keys(heights);
	const end = useScrollToEnd(ids.length, content, true, undefined, openAt);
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
		const thread = open({ openAt: "q2" });
		top = 300;
		thread.update({ openAt: "a2" });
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
