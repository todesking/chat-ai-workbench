import { describe, expect, it } from "vitest";
import {
	applyEdits,
	editsInRange,
	mathDelimiterEdits,
	normalizeMathDelimiters,
	sourceOffset,
} from "./math-delimiters.ts";

describe("normalizeMathDelimiters", () => {
	it("turns \\(...\\) into text math", () => {
		expect(normalizeMathDelimiters("Let \\(x^2 + 1\\) be")).toBe(
			"Let $$x^2 + 1$$ be",
		);
		expect(normalizeMathDelimiters("\\(a\\) and \\(\\frac{b}{c}\\)")).toBe(
			"$$a$$ and $$\\frac{b}{c}$$",
		);
	});

	it("turns \\[...\\] on its own lines into flow math", () => {
		expect(normalizeMathDelimiters("Then\n\n\\[\nx^2\n\\]\n\nso")).toBe(
			"Then\n\n$$\nx^2\n$$\n\nso",
		);
		expect(normalizeMathDelimiters("\\[x^2\\]")).toBe("$$\nx^2\n$$");
	});

	it("turns multi-line \\[...\\] into flow math", () => {
		expect(
			normalizeMathDelimiters(
				"\\[\n\\begin{aligned}\na &= b \\\\\nc &= d\n\\end{aligned}\n\\]",
			),
		).toBe("$$\n\\begin{aligned}\na &= b \\\\\nc &= d\n\\end{aligned}\n$$");
		expect(normalizeMathDelimiters("\\[ a +\n b \\]")).toBe("$$\na +\n b\n$$");
	});

	it("puts \\[...\\] in the middle of a line on lines of its own", () => {
		expect(normalizeMathDelimiters("where \\[x = 1\\] holds")).toBe(
			"where \n$$\nx = 1\n$$\nholds",
		);
	});

	it("keeps \\[...\\] inside blockquotes and list items", () => {
		expect(normalizeMathDelimiters("> \\[\n> x\n> \\]")).toBe(
			"> $$\n> x\n> $$",
		);
		expect(normalizeMathDelimiters("> see \\[x\\]")).toBe(
			"> see \n> $$\n> x\n> $$",
		);
		expect(normalizeMathDelimiters("- item \\[x\\]\n- next")).toBe(
			"- item \n  $$\n  x\n  $$\n- next",
		);
		expect(normalizeMathDelimiters("1. \\[x\\]")).toBe("1. $$\n   x\n   $$");
	});

	it("leaves fenced code blocks unchanged", () => {
		const source = "```latex\n\\(x\\) and \\[y\\]\n```\n\n~~~\n\\(z\\)\n~~~";
		expect(normalizeMathDelimiters(source)).toBe(source);
		expect(normalizeMathDelimiters("```\n\\(a\\)\n```\n\\(b\\)")).toBe(
			"```\n\\(a\\)\n```\n$$b$$",
		);
	});

	it("leaves code blocks starting on the line of a list marker unchanged", () => {
		for (const [first, rest] of [
			["- ", "  "],
			["* ", "  "],
			["+ ", "  "],
			["1. ", "   "],
			["12) ", "    "],
			["-\t", "\t"],
			["- - ", "    "],
			["1. - ", "     "],
			["> - ", ">   "],
			["> 1. ", ">    "],
			["- > ", "  > "],
		]) {
			const code = `${first}\`\`\`js\n${rest}\\(x\\) \\[y\\]\n${rest}\`\`\`\n`;
			expect(normalizeMathDelimiters(`${code}\n\\(a\\)\n\n\\[b\\]`)).toBe(
				`${code}\n$$a$$\n\n$$\nb\n$$`,
			);
		}
	});

	it("does not close a code block at a fence after a list marker", () => {
		const code = "- ```md\n  - ```\n  \\(x\\)\n  ```\n";
		expect(normalizeMathDelimiters(`${code}\n\\(a\\)`)).toBe(`${code}\n$$a$$`);
		const top = "```md\n- ```\n1. ```\n\\(x\\)\n```\n";
		expect(normalizeMathDelimiters(`${top}\\(a\\)`)).toBe(`${top}$$a$$`);
	});

	it("ends a code block without a closing fence with its list item", () => {
		const code = "- ```js\n  \\(x\\)\n\n";
		expect(normalizeMathDelimiters(`${code}Then \\(a\\)`)).toBe(
			`${code}Then $$a$$`,
		);
		// The unindented fence starts another code block.
		const reopened = "1. ```js\n   \\(x\\)\n```\n\\(y\\)\n";
		expect(normalizeMathDelimiters(reopened)).toBe(reopened);
	});

	it("does not take a fence in an indented code block of a list item as one", () => {
		expect(normalizeMathDelimiters("-     ```\n\n\\(a\\)")).toBe(
			"-     ```\n\n$$a$$",
		);
	});

	it("leaves an unterminated fenced code block unchanged", () => {
		const source = "\\(a\\)\n\n```\n\\(b\\)\n";
		expect(normalizeMathDelimiters(source)).toBe("$$a$$\n\n```\n\\(b\\)\n");
	});

	it("keeps \\[...\\] in table rows on one line", () => {
		for (const [first, rest] of [
			["", ""],
			["> ", "> "],
			["- ", "  "],
			["1. ", "   "],
			["> - ", ">   "],
			["- - ", "    "],
		]) {
			const table = (a: string, b: string) =>
				[
					`${first}| Name | ${a} |`,
					`${rest}|---|:-:|`,
					`${rest}| x | see ${b} here |`,
					`${rest}| ${b} | ${a} |`,
				].join("\n");
			expect(normalizeMathDelimiters(table("\\[a^2\\]", "\\[ b \\]"))).toBe(
				table("$$a^2$$", "$$ b $$"),
			);
		}
	});

	it("finds tables without outer pipes, with one column and below a paragraph", () => {
		expect(normalizeMathDelimiters("\\[a\\] | b\n--- | :--\n\\[c\\] | d")).toBe(
			"$$a$$ | b\n--- | :--\n$$c$$ | d",
		);
		expect(normalizeMathDelimiters("| \\[a\\] |\r\n|-|\r\n| \\[b\\] |")).toBe(
			"| $$a$$ |\r\n|-|\r\n| $$b$$ |",
		);
		expect(
			normalizeMathDelimiters(
				"Text \\[t\\]\n| a \\| b | c |\n|-|-|\n| \\[x\\]",
			),
		).toBe("Text \n$$\nt\n$$\n| a \\| b | c |\n|-|-|\n| $$x$$");
	});

	it("puts \\[...\\] on its own lines around tables", () => {
		expect(
			normalizeMathDelimiters("\\[a\\]\n\n| b |\n|---|\n| c |\n\nd \\[e\\]"),
		).toBe("$$\na\n$$\n\n| b |\n|---|\n| c |\n\nd \n$$\ne\n$$");
		const table = "- | b |\n  |---|\n  | c |\n";
		expect(normalizeMathDelimiters(`${table}- d \\[e\\]`)).toBe(
			`${table}- d \n  $$\n  e\n  $$`,
		);
		expect(normalizeMathDelimiters(`${table}d \\[e\\]`)).toBe(
			`${table}d \n$$\ne\n$$`,
		);
	});

	it("puts \\[...\\] on its own lines where a | makes no table", () => {
		const rewritten = "| a \n$$\nx\n$$\n|";
		expect(normalizeMathDelimiters("| a \\[x\\] |")).toBe(rewritten);
		// A line below that is no delimiter row, or one of another cell count.
		expect(normalizeMathDelimiters("| a \\[x\\] |\n| b |")).toBe(
			`${rewritten}\n| b |`,
		);
		expect(normalizeMathDelimiters("| a \\[x\\] |\n---")).toBe(
			`${rewritten}\n---`,
		);
		expect(normalizeMathDelimiters("| a \\[x\\] |\n|---|---|")).toBe(
			`${rewritten}\n|---|---|`,
		);
	});

	it("leaves the rewriting of \\[...\\] over several lines of a table as it was", () => {
		expect(normalizeMathDelimiters("| a |\n|---|\n| \\[x\n| y\\] |")).toBe(
			"| a |\n|---|\n| \n$$\nx\n| y\n$$\n|",
		);
	});

	it("leaves inline code unchanged", () => {
		expect(normalizeMathDelimiters("use `\\(x\\)` for \\(x\\)")).toBe(
			"use `\\(x\\)` for $$x$$",
		);
		expect(normalizeMathDelimiters("``a ` \\[b\\]``")).toBe("``a ` \\[b\\]``");
	});

	it("leaves escaped backslashes unchanged", () => {
		expect(normalizeMathDelimiters("a \\\\(b\\\\) c")).toBe("a \\\\(b\\\\) c");
		expect(normalizeMathDelimiters("\\\\[x\\\\]")).toBe("\\\\[x\\\\]");
	});

	it("leaves unclosed delimiters unchanged", () => {
		expect(normalizeMathDelimiters("Let \\(x^2")).toBe("Let \\(x^2");
		expect(normalizeMathDelimiters("\\[\nx^2\n")).toBe("\\[\nx^2\n");
		expect(normalizeMathDelimiters("\\(a\n\nb\\)")).toBe("\\(a\n\nb\\)");
	});
});

describe("mathDelimiterEdits", () => {
	it("rewrites each \\(...\\) as one edit", () => {
		expect(mathDelimiterEdits("Let \\( h \\) be")).toEqual([
			{ start: 4, end: 11, text: "$$ h $$" },
		]);
	});

	it("rewrites \\[...\\] and the line breaks around it as separate edits", () => {
		expect(mathDelimiterEdits("where \\[x = 1\\] holds")).toEqual([
			{ start: 6, end: 6, text: "\n" },
			{ start: 6, end: 15, text: "$$\nx = 1\n$$" },
			{ start: 15, end: 16, text: "\n" },
		]);
		expect(mathDelimiterEdits("\\[\nx\n\\]  \nnext")).toEqual([
			{ start: 0, end: 7, text: "$$\nx\n$$" },
			{ start: 7, end: 9, text: "" },
		]);
	});

	it("rewrites \\[...\\] in a table row as one edit", () => {
		expect(mathDelimiterEdits("| a |\n|---|\n| \\[x\\]  |")).toEqual([
			{ start: 14, end: 19, text: "$$x$$" },
		]);
	});

	it("leaves code and $$ math alone", () => {
		expect(mathDelimiterEdits("```\n\\(a\\)\n```\n\\(b\\)")).toEqual([
			{ start: 14, end: 19, text: "$$b$$" },
		]);
		expect(mathDelimiterEdits("use `\\(x\\)` and $$y$$")).toEqual([]);
		expect(mathDelimiterEdits("no math")).toEqual([]);
	});

	it("gives the normalized source when applied", () => {
		for (const source of [
			"See \\(x\\) and \\[y\\] now",
			"> see \\[x\\]\n- item \\[\ny\n\\]\n- next",
			"```\n\\(a\\)\n```\n\\(b\\)",
		]) {
			expect(applyEdits(source, mathDelimiterEdits(source))).toBe(
				normalizeMathDelimiters(source),
			);
		}
	});
});

describe("sourceOffset", () => {
	// "where \n$$\nx = 1\n$$\nholds"
	const edits = mathDelimiterEdits("where \\[x = 1\\] holds");

	it("keeps offsets before the first edit", () => {
		expect(sourceOffset(edits, 3, "start")).toBe(3);
		expect(sourceOffset(edits, 6, "end")).toBe(6);
	});

	it("maps the ends of a rewritten math to the ends of the original", () => {
		expect(sourceOffset(edits, 7, "start")).toBe(6);
		expect(sourceOffset(edits, 18, "end")).toBe(15);
	});

	it("moves offsets inside a rewritten range to its start or end", () => {
		expect(sourceOffset(edits, 10, "start")).toBe(6);
		expect(sourceOffset(edits, 10, "end")).toBe(15);
		expect(sourceOffset(edits, 6, "start")).toBe(6);
	});

	it("shifts offsets after the edits", () => {
		expect(sourceOffset(edits, 19, "start")).toBe(16);
		expect(sourceOffset(edits, 24, "end")).toBe(21);
	});

	it("skips deleted ranges toward the side", () => {
		// "$$\nx\n$$\nnext" from "\\[\nx\n\\]  \nnext"
		const deleted = mathDelimiterEdits("\\[\nx\n\\]  \nnext");
		expect(sourceOffset(deleted, 7, "end")).toBe(7);
		expect(sourceOffset(deleted, 7, "start")).toBe(9);
	});

	it("is the identity without edits", () => {
		expect(sourceOffset([], 5, "start")).toBe(5);
	});
});

describe("editsInRange", () => {
	function check(source: string, start: number, end: number) {
		const edits = mathDelimiterEdits(source);
		const range = editsInRange(edits, start, end);
		expect(applyEdits(source.slice(range.start, range.end), range.edits)).toBe(
			normalizeMathDelimiters(source).slice(start, end),
		);
		return range;
	}

	it("maps ranges around a rewritten math", () => {
		const source = "where \\[x = 1\\] holds";
		expect(check(source, 0, 5)).toEqual({ start: 0, end: 5, edits: [] });
		expect(check(source, 7, 18)).toEqual({
			start: 6,
			end: 15,
			edits: [{ start: 0, end: 9, text: "$$\nx = 1\n$$" }],
		});
		expect(check(source, 19, 24)).toEqual({ start: 16, end: 21, edits: [] });
	});

	it("keeps edits inside the range", () => {
		const source = "- a \\[x\\] b\n- c";
		const range = check(source, 0, normalizeMathDelimiters(source).length);
		expect(range).toMatchObject({ start: 0, end: source.length });
		expect(range.edits).toHaveLength(3);
	});

	it("cuts an edit the range starts or ends inside", () => {
		expect(check("a \\(x\\) b", 3, 9)).toEqual({
			start: 2,
			end: 9,
			edits: [{ start: 0, end: 5, text: "$x$$" }],
		});
		expect(check("a \\(x\\) b", 0, 4)).toEqual({
			start: 0,
			end: 7,
			edits: [{ start: 2, end: 7, text: "$$" }],
		});
	});

	it("leaves out deletions at the ends of the range", () => {
		const source = "\\[\nx\n\\]  \nnext";
		expect(check(source, 0, 7)).toEqual({
			start: 0,
			end: 7,
			edits: [{ start: 0, end: 7, text: "$$\nx\n$$" }],
		});
		expect(check(source, 7, 12)).toEqual({ start: 9, end: 14, edits: [] });
	});
});
