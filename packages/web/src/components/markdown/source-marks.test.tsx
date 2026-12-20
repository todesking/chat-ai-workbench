import { fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Markdown } from "./markdown.tsx";
import type { SourceMark } from "./source-marks.ts";

// A mark on the first occurrence of `quote` in `source`.
function markOf(source: string, quote: string, id = quote): SourceMark {
	const start = source.indexOf(quote);
	if (start === -1) throw new Error(`not in the source: ${quote}`);
	return { start, end: start + quote.length, id, label: `Aside: ${id}` };
}

function renderMarked(
	source: string,
	marks: SourceMark[],
	onOpenMark?: (id: string) => void,
) {
	return render(
		<Markdown
			source={source}
			sourcePositions
			marks={marks}
			onOpenMark={onOpenMark}
		/>,
	).container;
}

function marksIn(container: Element): HTMLElement[] {
	return [...container.querySelectorAll<HTMLElement>("mark")];
}

// Every text leaf shows its own source range as written, and marks carry no
// range.
function expectPositions(container: Element, source: string) {
	for (const span of container.querySelectorAll(
		"span[data-source-leaf='text']",
	)) {
		const start = Number(span.getAttribute("data-source-start"));
		const end = Number(span.getAttribute("data-source-end"));
		if (span.textContent?.length === end - start) {
			expect(source.slice(start, end)).toBe(span.textContent);
		}
	}
	for (const mark of marksIn(container)) {
		expect(mark).not.toHaveAttribute("data-source-start");
		expect(mark).not.toHaveAttribute("data-source-end");
	}
}

describe("Markdown marks", () => {
	afterEach(() => {
		document.getSelection()?.removeAllRanges();
	});

	it("marks a citation whole within a run", () => {
		const marker = "\ue200cite\ue202turn0search0\ue201";
		const source = `Rust is fast. ${marker} And safe.`;
		const container = renderMarked(source, [
			markOf(source, `fast. ${marker} And`),
		]);
		const [mark, ...rest] = marksIn(container);
		expect(rest).toHaveLength(0);
		expect(mark?.querySelector("[data-citation]")).not.toBeNull();
		expect(mark).toHaveTextContent("fast. turn0search0 And");
		expectPositions(container, source);
	});

	it("does not open the mark from a citation's button", () => {
		const marker = "\ue200cite\ue202turn0search0\ue201";
		const source = `Rust is fast. ${marker}`;
		const onOpenMark = vi.fn();
		const container = renderMarked(
			source,
			[markOf(source, source)],
			onOpenMark,
		);
		const chip = container.querySelector("[data-citation] button");
		if (chip === null) throw new Error("no chip");
		fireEvent.click(chip);
		expect(onOpenMark).not.toHaveBeenCalled();
	});

	it("splits a text node in the middle", () => {
		const source = "Hello brave new world.";
		const container = renderMarked(source, [markOf(source, "brave new")]);
		const [mark, ...rest] = marksIn(container);
		expect(rest).toHaveLength(0);
		expect(mark).toHaveTextContent("brave new");
		expect(mark).toHaveAttribute("data-mark-id", "brave new");
		expect(container.querySelector("p")).toHaveTextContent(
			"Hello brave new world.",
		);
		expect(
			[...container.querySelectorAll("span[data-source-leaf='text']")].map(
				(span) => span.textContent,
			),
		).toEqual(["Hello ", "brave new", " world."]);
		expectPositions(container, source);
	});

	it("takes text nodes that differ from their source whole", () => {
		const source = "Before\n\nThe a \\* b star.";
		const container = renderMarked(source, [markOf(source, "b star")]);
		const [mark, ...rest] = marksIn(container);
		expect(rest).toHaveLength(0);
		expect(mark).toHaveTextContent("The a * b star.");
		expect(
			container.querySelectorAll("p")[1]?.querySelectorAll("span"),
		).toHaveLength(1);
	});

	it("takes math and inline code whole", () => {
		const source = "First $$x^2 + y$$ then `some code` last.";
		const container = renderMarked(source, [markOf(source, "y$$ then `some")]);
		const [mark, ...rest] = marksIn(container);
		expect(rest).toHaveLength(0);
		if (mark === undefined) throw new Error("no mark");
		expect(mark.querySelector(".katex")).not.toBeNull();
		expect(mark.querySelector("code")).toHaveTextContent("some code");
		expect(mark).toHaveTextContent(/then/);
		expect(mark).not.toHaveTextContent(/First|last/);
		expectPositions(container, source);
	});

	it("frames a code block in a mark and gives it a button", () => {
		const source = "Intro\n\n```ts\nconst a = 1;\nconst b = 2;\n```\n\nAfter";
		const onOpen = vi.fn();
		const container = renderMarked(
			source,
			[markOf(source, "a = 1", "code")],
			onOpen,
		);
		expect(marksIn(container)).toHaveLength(0);
		const block = container.querySelector("[data-source-leaf='code']");
		expect(block).toHaveAttribute("data-mark-id", "code");
		expect(block).toHaveClass("ring-2");
		const button = container.querySelector("button[aria-label='Aside: code']");
		if (button === null) throw new Error("no button");
		fireEvent.click(button);
		expect(onOpen).toHaveBeenCalledWith("code");
		onOpen.mockClear();
		const copy = container.querySelector("button[aria-label='Copy code']");
		if (copy === null) throw new Error("no copy button");
		fireEvent.click(copy);
		expect(onOpen).not.toHaveBeenCalled();
	});

	it("marks display math as a whole", () => {
		const source = "Intro\n\n$$\n\\frac{a}{b}\n$$\n\nAfter";
		const container = renderMarked(source, [markOf(source, "frac", "math")]);
		const math = container.querySelector("div[data-source-leaf='atomic']");
		expect(math).toHaveAttribute("data-mark-id", "math");
		expect(math).toHaveAttribute("role", "button");
		expect(math).toHaveClass("bg-highlight");
		expect(marksIn(container)).toHaveLength(0);
	});

	it("marks blocks after the first at their place in the source", () => {
		const source = "First para here.\n\nSecond \\(x\\) para here.";
		const start = source.lastIndexOf("para here");
		const container = renderMarked(source, [
			markOf(source, "para here.", "first"),
			{ start, end: start + 9, id: "second", label: "Aside: second" },
		]);
		const [first, second] = container.querySelectorAll("p");
		expect(first?.querySelector("mark")).toHaveTextContent("para here.");
		expect(second?.querySelector("mark")).toHaveTextContent("para here");
		expect(second?.querySelector("mark")).toHaveAttribute(
			"data-mark-id",
			"second",
		);
		expectPositions(container, source);
	});

	it("gives overlapping parts to the later mark", () => {
		const source = "Hello brave new world.";
		const older = markOf(source, "brave new", "older");
		const newer = markOf(source, "new world", "newer");
		const container = renderMarked(source, [older, newer]);
		expect(
			marksIn(container).map((mark) => [
				mark.getAttribute("data-mark-id"),
				mark.textContent,
			]),
		).toEqual([
			["older", "brave "],
			["newer", "new world"],
		]);
		expectPositions(container, source);

		const inside = renderMarked(source, [
			markOf(source, "brave new world", "outer"),
			markOf(source, "new", "inner"),
		]);
		expect(
			marksIn(inside).map((mark) => [
				mark.getAttribute("data-mark-id"),
				mark.textContent,
			]),
		).toEqual([
			["outer", "brave "],
			["inner", "new"],
			["outer", " world"],
		]);
	});

	it("wraps a mark across emphasis in one element, focusable once", () => {
		const source = "Some **bold** text here.\n\nNext paragraph.";
		const container = renderMarked(source, [
			markOf(source, "me **bold** text here.\n\nNext", "m"),
		]);
		const [first, second, ...rest] = marksIn(container);
		expect(rest).toHaveLength(0);
		expect(first?.querySelector("strong")).toHaveTextContent("bold");
		expect(first).toHaveTextContent("me bold text here.");
		expect(first).toHaveAttribute("role", "button");
		expect(first).toHaveAttribute("tabindex", "0");
		expect(first).toHaveAttribute("aria-label", "Aside: m");
		expect(second).toHaveTextContent("Next");
		expect(second).not.toHaveAttribute("role");
		expect(second).not.toHaveAttribute("tabindex");
		expectPositions(container, source);
	});

	it("marks text around and inside <strong> and <br> tags", () => {
		const source = "Some <strong>bold words</strong> and<br>more text.";
		const container = renderMarked(source, [
			markOf(source, "me <strong>bold", "a"),
			markOf(source, "and<br>more", "b"),
		]);
		// As for `**bold words**` and a hard break: the parts inside and
		// outside the strong element are marked apart.
		expect(
			marksIn(container).map((mark) => [
				mark.getAttribute("data-mark-id"),
				mark.textContent,
				mark.parentElement?.tagName,
			]),
		).toEqual([
			["a", "me ", "P"],
			["a", "bold", "STRONG"],
			["b", "and", "P"],
			["b", "more", "P"],
		]);
		expect(container.querySelector("strong")).toHaveTextContent("bold words");
		expectPositions(container, source);
	});

	it("renders as before without marks", () => {
		const source =
			"Intro **bold** and \\(x\\).\n\n```ts\nconst a = 1;\n```\n\n- item";
		const plain = render(<Markdown source={source} sourcePositions />).container
			.innerHTML;
		expect(renderMarked(source, []).innerHTML).toBe(plain);
		expect(
			renderMarked(source, [
				{ start: 200, end: 210, id: "outside", label: "Outside" },
			]).innerHTML,
		).toBe(plain);
		const withoutPositions = render(
			<Markdown source={source} marks={[markOf(source, "bold")]} />,
		).container;
		expect(marksIn(withoutPositions)).toHaveLength(0);
	});

	it("opens a mark on a click without a selection and from the keyboard", () => {
		const source = "Hello brave [new](https://example.com) world.";
		const onOpen = vi.fn();
		const container = renderMarked(
			source,
			[markOf(source, "brave [new](https://example.com) world", "m")],
			onOpen,
		);
		const [mark] = marksIn(container);
		if (mark === undefined) throw new Error("no mark");
		fireEvent.click(mark);
		expect(onOpen).toHaveBeenCalledWith("m");

		onOpen.mockClear();
		const link = container.querySelector("a");
		if (link === null) throw new Error("no link");
		fireEvent.click(link);
		expect(onOpen).not.toHaveBeenCalled();

		// A click ending a selection, or pressing while there is one.
		const range = document.createRange();
		range.selectNodeContents(mark);
		document.getSelection()?.addRange(range);
		fireEvent.click(mark);
		fireEvent.pointerDown(mark);
		document.getSelection()?.collapseToStart();
		fireEvent.click(mark);
		expect(onOpen).not.toHaveBeenCalled();

		fireEvent.pointerDown(mark);
		fireEvent.click(mark);
		expect(onOpen).toHaveBeenCalledTimes(1);

		onOpen.mockClear();
		fireEvent.keyDown(mark, { key: "Enter" });
		fireEvent.keyDown(mark, { key: " " });
		fireEvent.keyDown(mark, { key: "a" });
		expect(onOpen).toHaveBeenCalledTimes(2);
	});
});
