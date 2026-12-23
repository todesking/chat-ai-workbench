import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useHeightProperty } from "./use-height-property.ts";

function Page() {
	const composer = useHeightProperty("--composer-height");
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

describe("useHeightProperty", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
		FakeResizeObserver.instances = [];
	});

	it("writes the height to the parent at once and follows its changes", () => {
		vi.stubGlobal("ResizeObserver", FakeResizeObserver);
		vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
			new DOMRect(0, 0, 300, 64),
		);
		const { unmount } = render(<Page />);
		const page = screen.getByTestId("page");
		const [observer] = FakeResizeObserver.instances;
		expect(observer?.targets).toEqual([screen.getByTestId("composer")]);
		expect(page.style.getPropertyValue("--composer-height")).toBe("64px");

		observer?.resize(120);
		expect(page.style.getPropertyValue("--composer-height")).toBe("120px");
		observer?.resize(184.5);
		expect(page.style.getPropertyValue("--composer-height")).toBe("184.5px");

		unmount();
		expect(observer?.disconnected).toBe(true);
		expect(page.style.getPropertyValue("--composer-height")).toBe("");
	});

	it("does nothing without ResizeObserver", () => {
		vi.stubGlobal("ResizeObserver", undefined);
		render(<Page />);
		expect(
			screen.getByTestId("page").style.getPropertyValue("--composer-height"),
		).toBe("");
	});
});
