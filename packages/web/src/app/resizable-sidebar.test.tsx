import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ResizableSidebar } from "./resizable-sidebar.tsx";

const KEY = "caw:sidebar-width";

function renderSidebar() {
	const Content = vi.fn(() => <p>Content</p>);
	render(
		<ResizableSidebar>
			<Content />
		</ResizableSidebar>,
	);
	const box = screen.getByText("Content").parentElement;
	return { Content, box, handle: screen.getByRole("separator") };
}

describe("ResizableSidebar", () => {
	beforeEach(() => localStorage.clear());
	afterEach(() => localStorage.clear());

	it("follows a drag without rendering its content, and stores the width at the end", () => {
		const { Content, box, handle } = renderSidebar();
		expect(box).toHaveStyle({ width: "256px" });
		fireEvent.pointerDown(handle, { button: 0, clientX: 255 });
		fireEvent.pointerMove(handle, { clientX: 280 });
		expect(box).toHaveStyle({ width: "281px" });
		fireEvent.pointerMove(handle, { clientX: 299 });
		expect(box).toHaveStyle({ width: "300px" });
		expect(localStorage.getItem(KEY)).toBeNull();
		fireEvent.lostPointerCapture(handle);
		expect(localStorage.getItem(KEY)).toBe("300");

		fireEvent.pointerMove(handle, { clientX: 400 });
		expect(box).toHaveStyle({ width: "300px" });
		expect(Content).toHaveBeenCalledTimes(1);
	});

	it("shows the stored width in the first render", () => {
		localStorage.setItem(KEY, "300");
		expect(renderSidebar().box).toHaveStyle({ width: "300px" });
	});

	it("goes back to the default on a double click", () => {
		localStorage.setItem(KEY, "300");
		const { box, handle } = renderSidebar();
		fireEvent.doubleClick(handle);
		expect(box).toHaveStyle({ width: "256px" });
		expect(localStorage.getItem(KEY)).toBeNull();
	});

	it("is not dragged by the other buttons", () => {
		const { box, handle } = renderSidebar();
		fireEvent.pointerDown(handle, { button: 2, clientX: 255 });
		fireEvent.pointerMove(handle, { clientX: 300 });
		expect(box).toHaveStyle({ width: "256px" });
	});
});
