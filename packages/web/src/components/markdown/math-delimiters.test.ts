import { describe, expect, it } from "vitest";
import { normalizeMathDelimiters } from "./math-delimiters.ts";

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

	it("leaves an unterminated fenced code block unchanged", () => {
		const source = "\\(a\\)\n\n```\n\\(b\\)\n";
		expect(normalizeMathDelimiters(source)).toBe("$$a$$\n\n```\n\\(b\\)\n");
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
