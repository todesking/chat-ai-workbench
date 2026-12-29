import type { HighlighterCore } from "shiki/core";
import { beforeAll, describe, expect, it } from "vitest";
import { type HighlightedLine, highlightLines } from "./highlighted-lines.ts";
import { loadHighlighter } from "./highlighter.ts";

const TEXT = `# Heading

- item with **bold** and \`code\`
- [link](https://example.com/)

\`\`\`ts
# not a heading
\`\`\`

日本語の文章
`;

let instance: HighlighterCore;

beforeAll(async () => {
	instance = await loadHighlighter("markdown");
});

function highlight(text: string, previous: readonly HighlightedLine[] = []) {
	return highlightLines(instance, previous, text, Number.POSITIVE_INFINITY);
}

function highlightAll(text: string) {
	return highlight(text).lines;
}

const shown = (lines: readonly HighlightedLine[]) =>
	lines.map(({ text, tokens }) => ({ text, tokens }));

const textOf = (lines: readonly HighlightedLine[]) =>
	lines.map(({ tokens }) => tokens.map(({ text }) => text).join("")).join("\n");

describe("highlightLines", () => {
	it("colors the marks and leaves ordinary text without a color", () => {
		const { lines, finished } = highlight(TEXT);
		expect(finished).toBe(true);
		expect(textOf(lines)).toBe(TEXT);
		expect(lines[0]?.tokens).toEqual([
			{
				text: "# Heading",
				color: expect.stringMatching(/^light-dark\(#\w+, #\w+\)$/),
			},
		]);
		expect(lines[6]?.tokens).toEqual([
			{ text: "# not a heading", color: undefined },
		]);
		expect(lines[9]?.tokens).toEqual([
			{ text: "日本語の文章", color: undefined },
		]);
	});

	it.each([
		["typing in a line", TEXT.replace("item", "items")],
		["a new line at the start", `\n${TEXT}`],
		["removing lines", TEXT.replace(/- .*\n/g, "")],
		["opening a code block", TEXT.replace("- item", "```\n- item")],
		["closing one early", TEXT.replace("```ts", "")],
		["repeating lines", TEXT + TEXT],
		["another text", "Other\n# text"],
		["nothing", ""],
	])("gives after %s what it gives at once", (_, text) => {
		const { lines } = highlight(text, highlightAll(TEXT));
		expect(shown(lines)).toEqual(shown(highlightAll(text)));
	});

	it("keeps the lines an edit does not change", () => {
		const before = highlightAll(TEXT);
		const { lines } = highlight(TEXT.replace("item", "items"), before);
		expect(lines.filter((line, index) => line !== before[index])).toEqual([
			lines[2],
		]);
	});

	it("goes on where it stopped, with the whole text in the meantime", () => {
		const text = TEXT.replace("- item", "```\n- item");
		let result = highlightLines(instance, highlightAll(TEXT), text, 0);
		expect(result.finished).toBe(false);
		// The lines left have their earlier colors.
		expect(result.lines.at(-3)?.tokens).toEqual(
			highlightAll(TEXT).at(-3)?.tokens,
		);
		let slices = 1;
		while (!result.finished) {
			expect(textOf(result.lines)).toBe(text);
			result = highlightLines(instance, result.lines, text, 0);
			slices++;
		}
		expect(slices).toBeLessThanOrEqual(text.split("\n").length);
		expect(shown(result.lines)).toEqual(shown(highlightAll(text)));
	});

	it("starts over once a language used in code blocks has been loaded", async () => {
		const before = highlightAll(TEXT);
		await loadHighlighter("typescript");
		const text = TEXT.replace("# not a heading", "const a = 1;");
		const { lines } = highlight(text, before);
		expect(textOf(lines)).toBe(text);
		expect(shown(lines)).toEqual(shown(highlightAll(text)));
	});

	it("leaves very long lines without colors", () => {
		const text = `${"**a** ".repeat(1_000)}\n# Heading`;
		const { lines } = highlight(text);
		expect(lines[0]?.tokens).toHaveLength(1);
		expect(lines[1]?.tokens[0]?.color).toBeDefined();
		expect(textOf(lines)).toBe(text);
	});
});
