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

function paragraphQuote(root: Element, target: Element): string | undefined {
	const range = mathParagraphRange(root, target);
	if (range === null) return undefined;
	return quoteOfRange(range)?.quote;
}

const INTRO =
	"Intro paragraph with **bold words** and inline math \\(x^2 + y^2\\) here.";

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

	it("ignores clicks outside the root and on blocks", () => {
		const root = renderRoot(INTRO);
		expect(mathParagraphRange(root, document.body)).toBeNull();
		const paragraph = root.querySelector("p");
		if (paragraph === null) throw new Error("no paragraph");
		expect(mathParagraphRange(root, paragraph)).toBeNull();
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

	it("leave the selection of single and double clicks alone", () => {
		const root = renderRoot(INTRO);
		fireEvent.click(elementWith(root, " here."), { detail: 1 });
		fireEvent.click(elementWith(root, " here."), { detail: 2 });
		expect(document.getSelection()?.rangeCount).toBe(0);
	});
});
