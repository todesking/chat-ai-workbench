// remark-math only understands `$$`, so `\(...\)` becomes text math (`$$...$$`)
// and `\[...\]` becomes flow math (`$$` fences on their own lines) before the
// Markdown is parsed. Code (fenced and inline) and escaped backslashes (`\\(`)
// are left alone, as is a delimiter whose closing half has not arrived yet.

// \x60 is a backtick, written out so that the style checker does not read a
// template literal into the pattern.
const FENCE = /^((?:[ \t]*>)*[ \t]*)(\x60{3,}|~{3,})(.*)$/;
const LINE_PREFIX = /^((?:[ \t]*>)*[ \t]*)(?:([-*+]|\d{1,9}[.)])([ \t]+))?/;

type Segment = { code: boolean; text: string };

function splitFences(source: string): Segment[] {
	const lines = source.split(/(?<=\n)/);
	const segments: Segment[] = [];
	let text = "";
	let fence: { char: string; length: number } | undefined;
	const flush = (code: boolean) => {
		if (text !== "") segments.push({ code, text });
		text = "";
	};
	for (const line of lines) {
		const match = FENCE.exec(line.replace(/\r?\n$/, ""));
		if (fence === undefined) {
			if (
				match !== null &&
				!(match[2]?.startsWith("`") && match[3]?.includes("`"))
			) {
				flush(false);
				fence = { char: match[2]?.[0] ?? "`", length: match[2]?.length ?? 3 };
			}
			text += line;
		} else {
			text += line;
			if (
				match !== null &&
				match[2]?.[0] === fence.char &&
				(match[2]?.length ?? 0) >= fence.length &&
				match[3]?.trim() === ""
			) {
				flush(true);
				fence = undefined;
			}
		}
	}
	flush(fence !== undefined);
	return segments;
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

function displayMath(text: string, start: number, close: number): string {
	const prefix = linePrefix(text, start);
	const lineStart = text.lastIndexOf("\n", start - 1) + 1;
	const before = text.slice(lineStart, start);
	const lineEnd = text.indexOf("\n", close + 2);
	const after = text.slice(close + 2, lineEnd === -1 ? text.length : lineEnd);
	const content = text.slice(start + 2, close);

	const onlyContainers = LINE_PREFIX.exec(before)?.[0].length === before.length;
	let out = onlyContainers ? "" : `\n${prefix}`;
	out += /^[ \t]*\n/.test(content)
		? `$$${content.replace(/^[ \t]*/, "")}`
		: `$$\n${prefix}${content.trimStart()}`;
	out = /\n[ \t>]*$/.test(content)
		? `${out}$$`
		: `${out.trimEnd()}\n${prefix}$$`;
	if (after.trim() !== "") out += `\n${prefix}`;
	return out;
}

function normalizeText(text: string): string {
	let out = "";
	let i = 0;
	while (i < text.length) {
		const char = text[i];
		if (char === "`") {
			let length = 1;
			while (text[i + length] === "`") length++;
			const end = inlineCodeEnd(text, i, length);
			const stop = end === -1 ? i + length : end;
			out += text.slice(i, stop);
			i = stop;
			continue;
		}
		if (char !== "\\") {
			out += char;
			i++;
			continue;
		}
		const next = text[i + 1];
		if (next === "(") {
			const close = findClose(text, i + 2, ")", true);
			if (close !== -1) {
				out += `$$${text.slice(i + 2, close)}$$`;
				i = close + 2;
				continue;
			}
		} else if (next === "[") {
			const close = findClose(text, i + 2, "]", false);
			if (close !== -1) {
				out += displayMath(text, i, close);
				i = close + 2;
				while (text[i] === " " || text[i] === "\t") i++;
				continue;
			}
		}
		out += text.slice(i, i + 2);
		i += 2;
	}
	return out;
}

export function normalizeMathDelimiters(source: string): string {
	if (!source.includes("\\(") && !source.includes("\\[")) return source;
	return splitFences(source)
		.map((segment) =>
			segment.code ? segment.text : normalizeText(segment.text),
		)
		.join("");
}
