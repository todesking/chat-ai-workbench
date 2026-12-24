import { describe, expect, it } from "vitest";
import { highlightRanges } from "./text-highlight.ts";

function rootOf(html: string): HTMLElement {
	const root = document.createElement("div");
	root.innerHTML = html;
	return root;
}

function texts(ranges: Range[]): string[] {
	return ranges.map((range) => range.toString());
}

describe("highlightRanges", () => {
	it("finds every term in a text node", () => {
		const root = rootOf("Kyoto and Osaka, then Kyoto again");
		const ranges = highlightRanges(root, ["kyoto", "osaka"]);
		expect(texts(ranges)).toEqual(["Kyoto", "Osaka", "Kyoto"]);
		expect(ranges.map((range) => range.startOffset)).toEqual([0, 10, 22]);
		expect(
			ranges.every((range) => range.startContainer === range.endContainer),
		).toBe(true);
	});

	it("ignores case", () => {
		const root = rootOf("TYPESCRIPT, TypeScript and typescript");
		expect(texts(highlightRanges(root, ["TypeScript"]))).toEqual([
			"TYPESCRIPT",
			"TypeScript",
			"typescript",
		]);
	});

	it("looks into every text node below the root", () => {
		const root = rootOf(
			"<p>First <strong>term</strong> here</p><ul><li>term again</li></ul>",
		);
		const ranges = highlightRanges(root, ["term"]);
		expect(texts(ranges)).toEqual(["term", "term"]);
		expect(
			ranges.map((range) => range.startContainer.parentElement?.tagName),
		).toEqual(["STRONG", "LI"]);
	});

	it("does not find occurrences spanning text nodes", () => {
		const root = rootOf("ter<em>m</em>");
		expect(highlightRanges(root, ["term"])).toEqual([]);
	});

	it("merges overlapping occurrences into one range", () => {
		const root = rootOf("abcd");
		expect(texts(highlightRanges(root, ["abc", "bcd"]))).toEqual(["abcd"]);
	});

	it("returns nothing without a match or terms", () => {
		const root = rootOf("<p>Nothing to see</p>");
		expect(highlightRanges(root, ["absent"])).toEqual([]);
		expect(highlightRanges(root, [])).toEqual([]);
	});
});
