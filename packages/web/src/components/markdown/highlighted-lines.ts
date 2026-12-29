import type { GrammarState, HighlighterCore } from "shiki/core";
import { THEMES } from "./highlighter.ts";

const LANGUAGE = "markdown";

// The time a line takes grows with the square of its length.
const MAX_LINE_LENGTH = 1_000;

type Grammar = ReturnType<HighlighterCore["getLanguage"]>;

export type Token = {
	text: string;
	// Undefined for the color of ordinary text.
	color: string | undefined;
};

export type HighlightedLine = {
	// Stays with a line while other lines are edited.
	id: number;
	text: string;
	tokens: readonly Token[];
	// How the line was tokenized, undefined until it has been.
	from:
		| { grammar: Grammar; start: GrammarState | undefined; end: GrammarState }
		| undefined;
};

let lastId = 0;

function sameState(
	a: GrammarState | undefined,
	b: GrammarState | undefined,
): boolean {
	if (a === b) return true;
	const stack = a?.getInternalStack(THEMES.light);
	const other = b?.getInternalStack(THEMES.light);
	return (
		stack !== undefined && other !== undefined && stack.equals(other) === true
	);
}

function tokenizeLine(
	instance: HighlighterCore,
	text: string,
	start: GrammarState | undefined,
): { tokens: Token[]; end: GrammarState } {
	const result = instance.codeToTokensWithThemes(text, {
		lang: LANGUAGE,
		themes: THEMES,
		grammarState: start,
		tokenizeMaxLineLength: MAX_LINE_LENGTH,
	});
	const end = instance.getLastGrammarState(result);
	if (end === undefined) throw new Error("Shiki returned no grammar state");
	const ordinary = instance.getTheme(THEMES.light).fg.toLowerCase();
	const tokens: Token[] = [];
	for (const { content, variants } of result.flat()) {
		const light = variants.light?.color;
		const dark = variants.dark?.color;
		const color =
			light === undefined ||
			dark === undefined ||
			light.toLowerCase() === ordinary
				? undefined
				: `light-dark(${light}, ${dark})`;
		const last = tokens.at(-1);
		if (last !== undefined && last.color === color) last.text += content;
		else tokens.push({ text: content, color });
	}
	return { tokens, end };
}

// The previous lines at the start and at the end of the text that are still
// there, by their new index.
function keptLines(
	previous: readonly HighlightedLine[],
	texts: readonly string[],
): (index: number) => HighlightedLine | undefined {
	const most = Math.min(previous.length, texts.length);
	let before = 0;
	while (before < most && previous[before]?.text === texts[before]) before++;
	const shift = previous.length - texts.length;
	let after = texts.length;
	while (
		after > before &&
		after + shift > before &&
		previous[after + shift - 1]?.text === texts[after - 1]
	) {
		after--;
	}
	return (index) => {
		if (index < before) return previous[index];
		return index >= after ? previous[index + shift] : undefined;
	};
}

// The lines of `text` as Markdown, going on from those of an earlier text (or
// of the same one, when it was not `finished`): only the lines whose text or
// context has changed are tokenized, at least one and no more after `deadline`
// (of `performance.now()`). The lines left keep their earlier colors, or have
// none.
export function highlightLines(
	instance: HighlighterCore,
	previous: readonly HighlightedLine[],
	text: string,
	deadline: number,
): { lines: HighlightedLine[]; finished: boolean } {
	// Another one once a language that Markdown can embed has been loaded, and
	// it does not take the states of the one before.
	const grammar = instance.getLanguage(LANGUAGE);
	const texts = text.split("\n");
	const kept = keptLines(previous, texts);
	let state: GrammarState | undefined;
	let finished = true;
	let tokenized = false;
	const lines = texts.map((text, index): HighlightedLine => {
		const line = kept(index);
		if (finished) {
			if (
				line?.from !== undefined &&
				line.from.grammar === grammar &&
				sameState(line.from.start, state)
			) {
				state = line.from.end;
				return line;
			}
			if (!tokenized || performance.now() < deadline) {
				tokenized = true;
				const start = state;
				const { tokens, end } = tokenizeLine(instance, text, start);
				state = end;
				const id = line?.id ?? ++lastId;
				return { id, text, tokens, from: { grammar, start, end } };
			}
			finished = false;
		}
		return (
			line ?? {
				id: ++lastId,
				text,
				tokens: [{ text, color: undefined }],
				from: undefined,
			}
		);
	});
	return { lines, finished };
}
