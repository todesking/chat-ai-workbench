import { fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Markdown } from "./markdown.tsx";
import { mathParagraphRange } from "./paragraph-selection.ts";
import { quoteOfRange } from "./source-selection.ts";

function renderRoot(source: string): Element {
	const { container } = render(<Markdown source={source} sourcePositions />);
	const root = container.firstElementChild;
	if (root === null) throw new Error("not rendered");
	return root;
}

// The element holding the text node that contains `text`.
function elementWith(root: Element, text: string): Element {
	const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
	for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
		if (node instanceof Text && node.data.includes(text)) {
			if (node.parentElement === null) break;
			return node.parentElement;
		}
	}
	throw new Error(`no text node with ${text}`);
}

function katexHtml(root: Element, nth = 0): Element {
	const found = root.querySelectorAll(".katex-html").item(nth);
	if (found === null) throw new Error("no math");
	return found;
}

function textOf(root: Element, text: string): Text {
	const element = elementWith(root, text);
	const node = [...element.childNodes].find(
		(child) => child instanceof Text && child.data.includes(text),
	);
	if (!(node instanceof Text)) throw new Error(`no text node with ${text}`);
	return node;
}

function paragraphOf(root: Element, text: string): Element {
	const paragraph = elementWith(root, text).closest("p");
	if (paragraph === null) throw new Error(`no paragraph with ${text}`);
	return paragraph;
}

function collapsedAt(node: Node, offset: number): Range {
	const range = document.createRange();
	range.setStart(node, offset);
	return range;
}

function quoteOf(range: Range | null): string | undefined {
	return range === null ? undefined : quoteOfRange(range)?.quote;
}

function paragraphQuote(root: Element, target: Element): string | undefined {
	const range = mathParagraphRange(root, target);
	if (range === null) return undefined;
	return quoteOfRange(range)?.quote;
}

const INTRO =
	"Intro paragraph with **bold words** and inline math \\(x^2 + y^2\\) here.";

const THREE = [
	"Zeroth plain para end.",
	"First para with $$m$$ math end.",
	"Second plain para end.",
	"Third para words end.",
].join("\n\n");

describe("mathParagraphRange", () => {
	it("takes a paragraph with inline math whole wherever it is clicked", () => {
		const root = renderRoot(`${INTRO}\n\nNext paragraph.`);
		for (const target of [
			elementWith(root, "Intro"),
			elementWith(root, "bold words"),
			elementWith(root, " here."),
			katexHtml(root),
		]) {
			expect(paragraphQuote(root, target)).toBe(INTRO);
		}
	});

	it("starts and ends at the paragraph's text", () => {
		const root = renderRoot(`${INTRO}\n\nNext paragraph.`);
		const range = mathParagraphRange(root, elementWith(root, "Intro"));
		expect(range?.toString()).toMatch(/^Intro paragraph with .* here\.$/s);
	});

	it("leaves paragraphs without inline math alone", () => {
		const root = renderRoot(`${INTRO}\n\nNext paragraph.`);
		expect(mathParagraphRange(root, elementWith(root, "Next"))).toBeNull();
	});

	it("stops at a nested list", () => {
		const root = renderRoot("- first $$x$$ item\n  - nested $$y$$ one");
		expect(paragraphQuote(root, elementWith(root, " item"))).toBe(
			"first $$x$$ item",
		);
		expect(paragraphQuote(root, elementWith(root, "nested"))).toBe(
			"nested $$y$$ one",
		);
	});

	it("stops at line breaks", () => {
		const root = renderRoot("line one $$x$$ end\\\nline two $$y$$ end");
		expect(paragraphQuote(root, elementWith(root, "line one"))).toBe(
			"line one $$x$$ end",
		);
		expect(paragraphQuote(root, katexHtml(root, 1))).toBe("line two $$y$$ end");
	});

	it("stays in a table cell", () => {
		const root = renderRoot("| A | B |\n| --- | --- |\n| a $$x$$ b | c |");
		const range = mathParagraphRange(root, elementWith(root, "a "));
		expect(range?.toString()).toMatch(/^a .* b$/s);
	});

	it("takes display math whole", () => {
		const root = renderRoot("Before.\n\n$$\nE = mc^2\n$$\n\nAfter.");
		expect(paragraphQuote(root, katexHtml(root))).toBe("$$\nE = mc^2\n$$");
	});

	it("ignores clicks outside the root", () => {
		const root = renderRoot(INTRO);
		expect(mathParagraphRange(root, document.body)).toBeNull();
	});

	it("finds the paragraph from the selection when a block is clicked", () => {
		const root = renderRoot(`${INTRO}\n\nNext paragraph.`);
		const paragraph = paragraphOf(root, "Intro");
		expect(mathParagraphRange(root, paragraph)).toBeNull();
		// Chromium starts the paragraph after the math, or in its MathML.
		const afterMath = collapsedAt(textOf(root, " here."), 0);
		expect(quoteOf(mathParagraphRange(root, paragraph, afterMath))).toBe(INTRO);
		const mathml = root.querySelector(".katex-mathml mi");
		if (mathml === null) throw new Error("no MathML");
		const inMath = collapsedAt(mathml, 0);
		expect(quoteOf(mathParagraphRange(root, paragraph, inMath))).toBe(INTRO);
		const atParagraph = collapsedAt(paragraph, 0);
		expect(quoteOf(mathParagraphRange(root, paragraph, atParagraph))).toBe(
			INTRO,
		);
	});

	it("leaves a clicked block alone when the selection has no math", () => {
		const root = renderRoot(`${INTRO}\n\nNext paragraph.`);
		const paragraph = paragraphOf(root, "Next");
		const selected = collapsedAt(textOf(root, "Next"), 0);
		expect(mathParagraphRange(root, paragraph, selected)).toBeNull();
	});

	it("keeps a selection running out of the paragraph's text", () => {
		const root = renderRoot(THREE);
		const first = textOf(root, "First");
		const last = textOf(root, "Third");
		const selected = document.createRange();
		selected.setStart(first, 0);
		selected.setEnd(last, last.length);
		// A triple-click drag over several paragraphs is clicked on their parent.
		expect(mathParagraphRange(root, root, selected)).toBeNull();
		expect(
			mathParagraphRange(root, elementWith(root, "First"), selected),
		).toBeNull();
		const before = document.createRange();
		before.setStart(textOf(root, "Zeroth"), 2);
		before.setEnd(textOf(root, " math end."), 3);
		expect(mathParagraphRange(root, root, before)).toBeNull();
	});

	it("takes a selection ending at the start of the next paragraph", () => {
		const root = renderRoot(THREE);
		const selected = document.createRange();
		selected.setStart(textOf(root, " math end."), 0);
		selected.setEnd(textOf(root, "Second"), 0);
		expect(quoteOf(mathParagraphRange(root, root, selected))).toBe(
			"First para with $$m$$ math end.",
		);
	});

	it("keeps a selection running into the next table row", () => {
		const root = renderRoot(
			"| A | B |\n| --- | --- |\n| cell $$t$$ tail | plain |\n| row2 | x |",
		);
		const selected = document.createRange();
		selected.setStart(textOf(root, "cell"), 0);
		selected.setEnd(textOf(root, "row2"), 4);
		const body = root.querySelector("tbody");
		if (body === null) throw new Error("no table body");
		expect(mathParagraphRange(root, body, selected)).toBeNull();
	});
});

describe("triple clicks", () => {
	afterEach(() => {
		document.getSelection()?.removeAllRanges();
	});

	function selectedQuote(): string | undefined {
		const selection = document.getSelection();
		if (selection === null || selection.rangeCount === 0) return undefined;
		return quoteOfRange(selection.getRangeAt(0))?.quote;
	}

	it("select a paragraph with inline math whole", () => {
		const root = renderRoot(`${INTRO}\n\nNext paragraph.`);
		fireEvent.click(elementWith(root, " here."), { detail: 3 });
		expect(selectedQuote()).toBe(INTRO);
	});

	it("select it from the browser's selection when the paragraph is clicked", () => {
		const root = renderRoot(`${INTRO}\n\nNext paragraph.`);
		const here = textOf(root, " here.");
		document.getSelection()?.setBaseAndExtent(here, 0, here, here.length);
		fireEvent.click(paragraphOf(root, "Intro"), { detail: 3 });
		expect(selectedQuote()).toBe(INTRO);
	});

	it("keep a selection over several paragraphs", () => {
		const root = renderRoot(THREE);
		const first = textOf(root, "First");
		const last = textOf(root, "Third");
		document.getSelection()?.setBaseAndExtent(last, last.length, first, 0);
		fireEvent.click(root, { detail: 3 });
		expect(selectedQuote()).toBe(
			"First para with $$m$$ math end.\n\nSecond plain para end.\n\nThird para words end.",
		);
	});

	it("leave the selection of single and double clicks alone", () => {
		const root = renderRoot(INTRO);
		fireEvent.click(elementWith(root, " here."), { detail: 1 });
		fireEvent.click(elementWith(root, " here."), { detail: 2 });
		expect(document.getSelection()?.rangeCount).toBe(0);
	});
});
