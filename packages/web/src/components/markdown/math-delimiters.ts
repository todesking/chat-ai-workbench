// remark-math only understands `$$`, so `\(...\)` becomes text math (`$$...$$`)
// and `\[...\]` becomes flow math (`$$` fences on their own lines), or text math
// in a table row, which must stay on one line, before the Markdown is parsed.
// Code (fenced and inline) and escaped backslashes (`\\(`) are left alone, as is
// a delimiter whose closing half has not arrived yet.

// \x60 is a backtick, written out so that the style checker does not read a
// template literal into the pattern.
const FENCE = /^(\x60{3,}|~{3,})(.*)$/;
const QUOTES = /^(?:[ \t]*>)*[ \t]*/;
// Blockquote and list markers. A list marker with five or more spaces after it
// starts an indented code block.
const CONTAINERS =
	/^(?:[ \t]*(?:>|(?:[-*+]|\d{1,9}[.)])(?=[ \t]{1,4}(?![ \t]))))*[ \t]*/;
const LINE_PREFIX = /^((?:[ \t]*>)*[ \t]*)(?:([-*+]|\d{1,9}[.)])([ \t]+))?/;

function width(prefix: string): number {
	let column = 0;
	for (const char of prefix) column += char === "\t" ? 4 - (column % 4) : 1;
	return column;
}

type Line = {
	quotes: number;
	// Whether the line starts a list item.
	item: boolean;
	// The column the content starts at.
	column: number;
	content: string;
};

function parseLine(line: string): Line {
	const prefix = CONTAINERS.exec(line)?.[0] ?? "";
	return {
		quotes: prefix.split(">").length - 1,
		item: /[^ \t>]/.test(prefix.slice(prefix.lastIndexOf(">") + 1)),
		column: width(prefix),
		content: line.slice(prefix.length).trim(),
	};
}

type Segment = { code: boolean; text: string };

// Whether a line in a code block that started a list item is indented less than
// the item, which ends both.
function leavesItem(line: string, opening: Line): boolean {
	const prefix = QUOTES.exec(line)?.[0] ?? "";
	return (
		opening.item &&
		line.slice(prefix.length).trim() !== "" &&
		width(prefix) < opening.column
	);
}

function splitFences(source: string): Segment[] {
	const lines = source.split(/(?<=\n)/);
	const segments: Segment[] = [];
	let text = "";
	let fence: { char: string; length: number; line: Line } | undefined;
	const flush = (code: boolean) => {
		if (text !== "") segments.push({ code, text });
		text = "";
	};
	for (const line of lines) {
		if (fence !== undefined && leavesItem(line, fence.line)) {
			flush(true);
			fence = undefined;
		}
		// Only the opening fence may follow a list marker: one in front of a fence
		// inside the code is part of the code.
		const prefix = fence === undefined ? CONTAINERS : QUOTES;
		const [, marks = "", info = ""] =
			FENCE.exec(line.replace(/\r?\n$/, "").replace(prefix, "")) ?? [];
		if (fence === undefined) {
			if (marks !== "" && !(marks.startsWith("`") && info.includes("`"))) {
				flush(false);
				fence = {
					char: marks.charAt(0),
					length: marks.length,
					line: parseLine(line),
				};
			}
			text += line;
		} else {
			text += line;
			if (
				marks.startsWith(fence.char) &&
				marks.length >= fence.length &&
				info.trim() === ""
			) {
				flush(true);
				fence = undefined;
			}
		}
	}
	flush(fence !== undefined);
	return segments;
}

const DELIMITER_ROW =
	/^\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*(?:\|[ \t]*)?$/;
const HEADING = /^#{1,6}(?:[ \t]|$)/;

function cellCount(row: string): number {
	const cells = row.replace(/^\|/, "");
	if (cells === "") return 0;
	const pipes = [...cells.matchAll(/\\[\\|]|\|/g)].filter(
		([match]) => match === "|",
	);
	const closed = pipes.at(-1)?.index === cells.length - 1;
	return pipes.length + (closed ? 0 : 1);
}

function isDelimiterRow(line: Line, header: Line): boolean {
	return (
		/[|:]/.test(line.content) &&
		DELIMITER_ROW.test(line.content) &&
		cellCount(line.content) === cellCount(header.content)
	);
}

// Whether a line below a table's header is in the same blockquote and list
// item, without starting a block of its own.
function continuesTable(line: Line, header: Line): boolean {
	return (
		line.content !== "" &&
		!line.item &&
		line.quotes === header.quotes &&
		(!header.item || line.column >= header.column) &&
		!HEADING.test(line.content)
	);
}

// The offsets at which the lines of tables start: the header row above each
// delimiter row, the delimiter row and the rows below it.
function tableLineStarts(text: string): Set<number> {
	const starts = new Set<number>();
	let header: Line | undefined;
	let previous: { start: number; line: Line } | undefined;
	let start = 0;
	for (const source of text.split(/(?<=\n)/)) {
		const line = parseLine(source);
		if (header !== undefined && !continuesTable(line, header)) {
			header = undefined;
		} else if (
			header === undefined &&
			previous !== undefined &&
			!HEADING.test(previous.line.content) &&
			continuesTable(line, previous.line) &&
			isDelimiterRow(line, previous.line)
		) {
			header = previous.line;
			starts.add(previous.start);
		}
		if (header !== undefined) starts.add(start);
		previous = { start, line };
		start += source.length;
	}
	return starts;
}

// The container prefix (blockquote markers, list indentation) that a line
// inserted into the current line needs to stay in the same block.
function linePrefix(text: string, index: number): string {
	const line = text.slice(text.lastIndexOf("\n", index - 1) + 1, index);
	const match = LINE_PREFIX.exec(line);
	if (match === null) return "";
	const [, quote = "", marker, space = ""] = match;
	return marker === undefined
		? quote
		: quote + " ".repeat(marker.length + space.length);
}

const BLANK_LINE = /\n[ \t]*\n/y;

function isBlankLineAt(text: string, index: number): boolean {
	BLANK_LINE.lastIndex = index;
	return BLANK_LINE.test(text);
}

// Index of the backslash of the closing `\)` / `\]`, skipping escaped characters.
function findClose(
	text: string,
	from: number,
	close: string,
	stopAtBlankLine: boolean,
): number {
	for (let i = from; i < text.length; i++) {
		const char = text[i];
		if (char === "\\") {
			if (text[i + 1] === close) return i;
			i++;
		} else if (stopAtBlankLine && char === "\n" && isBlankLineAt(text, i)) {
			return -1;
		}
	}
	return -1;
}

function inlineCodeEnd(text: string, start: number, length: number): number {
	const fence = "`".repeat(length);
	let i = start + length;
	while (i < text.length) {
		const next = text.indexOf(fence, i);
		if (next === -1) return -1;
		let end = next + length;
		while (text[end] === "`") end++;
		if (end - next === length) {
			return /\n[ \t]*\n/.test(text.slice(start, end)) ? -1 : end;
		}
		i = end;
	}
	return -1;
}

// One rewrite: `start`..`end` of the source became `text`.
export type MathDelimiterEdit = { start: number; end: number; text: string };

// The rewrite of the `\[...\]` whose backslash is at `start`: `lead` is
// inserted before it, the delimiters and the content become `body`, and the
// spaces after it (up to `end`) become `trail`.
function displayMath(
	text: string,
	start: number,
	close: number,
): { lead: string; body: string; trail: string; end: number } {
	const prefix = linePrefix(text, start);
	const lineStart = text.lastIndexOf("\n", start - 1) + 1;
	const before = text.slice(lineStart, start);
	const lineEnd = text.indexOf("\n", close + 2);
	const after = text.slice(close + 2, lineEnd === -1 ? text.length : lineEnd);
	const content = text.slice(start + 2, close);

	const onlyContainers = LINE_PREFIX.exec(before)?.[0].length === before.length;
	const lead = onlyContainers ? "" : `\n${prefix}`;
	let body = /^[ \t]*\n/.test(content)
		? `$$${content.replace(/^[ \t]*/, "")}`
		: `$$\n${prefix}${content.trimStart()}`;
	body = /\n[ \t>]*$/.test(content)
		? `${body}$$`
		: `${body.trimEnd()}\n${prefix}$$`;
	let end = close + 2;
	while (text[end] === " " || text[end] === "\t") end++;
	const trail = after.trim() === "" ? "" : `\n${prefix}`;
	return { lead, body, trail, end };
}

function textEdits(text: string, base: number): MathDelimiterEdit[] {
	const edits: MathDelimiterEdit[] = [];
	const add = (start: number, end: number, replacement: string) => {
		if (text.slice(start, end) === replacement) return;
		edits.push({ start: base + start, end: base + end, text: replacement });
	};
	const tableLines = text.includes("\\[")
		? tableLineStarts(text)
		: new Set<number>();
	const inTableRow = (start: number, end: number) =>
		tableLines.has(text.lastIndexOf("\n", start) + 1) &&
		!text.slice(start, end).includes("\n");
	let i = 0;
	while (i < text.length) {
		const char = text[i];
		if (char === "`") {
			let length = 1;
			while (text[i + length] === "`") length++;
			const end = inlineCodeEnd(text, i, length);
			i = end === -1 ? i + length : end;
			continue;
		}
		if (char !== "\\") {
			i++;
			continue;
		}
		const next = text[i + 1];
		if (next === "(") {
			const close = findClose(text, i + 2, ")", true);
			if (close !== -1) {
				add(i, close + 2, `$$${text.slice(i + 2, close)}$$`);
				i = close + 2;
				continue;
			}
		} else if (next === "[") {
			const close = findClose(text, i + 2, "]", false);
			if (close !== -1 && inTableRow(i, close)) {
				add(i, close + 2, `$$${text.slice(i + 2, close)}$$`);
				i = close + 2;
				continue;
			}
			if (close !== -1) {
				const { lead, body, trail, end } = displayMath(text, i, close);
				add(i, i, lead);
				add(i, close + 2, body);
				add(close + 2, end, trail);
				i = end;
				continue;
			}
		}
		i += 2;
	}
	return edits;
}

// The rewrites `normalizeMathDelimiters` makes, in order. A math is rewritten
// as one edit (`\[...\]` outside tables also gets edits for the line breaks
// around it).
export function mathDelimiterEdits(source: string): MathDelimiterEdit[] {
	if (!source.includes("\\(") && !source.includes("\\[")) return [];
	const edits: MathDelimiterEdit[] = [];
	let offset = 0;
	for (const segment of splitFences(source)) {
		if (!segment.code) edits.push(...textEdits(segment.text, offset));
		offset += segment.text.length;
	}
	return edits;
}

export function applyEdits(
	source: string,
	edits: readonly MathDelimiterEdit[],
): string {
	let out = "";
	let at = 0;
	for (const edit of edits) {
		out += source.slice(at, edit.start) + edit.text;
		at = edit.end;
	}
	return out + source.slice(at);
}

// Maps an offset in the rewritten source back to the source. An offset inside
// a rewritten range moves to the start (`side` "start") or the end ("end") of
// the range in the source; at a deleted range, "start" goes after it and
// "end" before it.
export function sourceOffset(
	edits: readonly MathDelimiterEdit[],
	offset: number,
	side: "start" | "end",
): number {
	// The source offset minus the rewritten one after the edits passed so far.
	let delta = 0;
	for (const edit of edits) {
		const start = edit.start - delta;
		if (offset < start || (offset === start && side === "end")) break;
		if (offset < start + edit.text.length) {
			return side === "start" ? edit.start : edit.end;
		}
		delta += edit.end - edit.start - edit.text.length;
	}
	return offset + delta;
}

// The source range that `start`..`end` of the rewritten source comes from,
// with the edits that turn that range of the source into that range of the
// rewritten source (offsets relative to the range's start).
export function editsInRange(
	edits: readonly MathDelimiterEdit[],
	start: number,
	end: number,
): { start: number; end: number; edits: MathDelimiterEdit[] } {
	const sourceStart = sourceOffset(edits, start, "start");
	const sourceEnd = sourceOffset(edits, end, "end");
	const local: MathDelimiterEdit[] = [];
	let delta = 0;
	for (const edit of edits) {
		const from = edit.start - delta;
		const to = from + edit.text.length;
		delta += edit.end - edit.start - edit.text.length;
		const inside =
			edit.text === "" ? start < from && from < end : from < end && to > start;
		if (!inside) continue;
		local.push({
			start: edit.start - sourceStart,
			end: edit.end - sourceStart,
			text: edit.text.slice(
				Math.max(start - from, 0),
				Math.min(end, to) - from,
			),
		});
	}
	return { start: sourceStart, end: sourceEnd, edits: local };
}

export function normalizeMathDelimiters(source: string): string {
	return applyEdits(source, mathDelimiterEdits(source));
}
