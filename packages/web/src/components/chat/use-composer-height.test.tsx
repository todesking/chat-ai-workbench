import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useComposerHeight } from "./use-composer-height.ts";

function Page() {
	const composer = useComposerHeight();
	return (
		<div data-testid="page">
			<div ref={composer} data-testid="composer" />
		</div>
	);
}

class FakeResizeObserver {
	static instances: FakeResizeObserver[] = [];
	readonly callback: ResizeObserverCallback;
	readonly targets: Element[] = [];
	disconnected = false;

	constructor(callback: ResizeObserverCallback) {
		this.callback = callback;
		FakeResizeObserver.instances.push(this);
	}

	observe(target: Element) {
		this.targets.push(target);
	}

	unobserve() {}

	disconnect() {
		this.disconnected = true;
	}

	resize(blockSize: number) {
		const entries = this.targets.map((target) => ({
			target,
			borderBoxSize: [{ blockSize, inlineSize: 0 }],
			contentBoxSize: [],
			devicePixelContentBoxSize: [],
			contentRect: target.getBoundingClientRect(),
		}));
		act(() => this.callback(entries, this));
	}
}

describe("useComposerHeight", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		FakeResizeObserver.instances = [];
	});

	it("writes the composer height to the page and follows its changes", () => {
		vi.stubGlobal("ResizeObserver", FakeResizeObserver);
		const { unmount } = render(<Page />);
		const page = screen.getByTestId("page");
		const [observer] = FakeResizeObserver.instances;
		expect(observer?.targets).toEqual([screen.getByTestId("composer")]);

		observer?.resize(120);
		expect(page.style.getPropertyValue("--composer-height")).toBe("120px");
		observer?.resize(184.5);
		expect(page.style.getPropertyValue("--composer-height")).toBe("184.5px");

		unmount();
		expect(observer?.disconnected).toBe(true);
	});

	it("does nothing without ResizeObserver", () => {
		vi.stubGlobal("ResizeObserver", undefined);
		render(<Page />);
		expect(
			screen.getByTestId("page").style.getPropertyValue("--composer-height"),
		).toBe("");
	});
});
