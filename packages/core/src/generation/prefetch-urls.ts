// The http(s) URLs written in a user message's text parts, in order of first
// appearance, without those in code, at most `maxUrls` of them.
export function prefetchUrlsOf(
	texts: readonly string[],
	maxUrls: number,
): string[] {
	const urls: string[] = [];
	for (const text of texts) {
		for (const url of urlsIn(withoutCode(text))) {
			if (urls.length >= maxUrls) return urls;
			if (!urls.includes(url)) urls.push(url);
		}
	}
	return urls;
}

// Stops at whitespace, at characters that cannot appear in a URL written in
// text (`<`, `>`, `"`, backticks), and at CJK punctuation and full-width
// symbols, which a URL never contains but Japanese text puts right after one.
const URL_PATTERN =
	/https?:\/\/[^\s<>"`\u3000-\u303f\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65]+/gi;

const TRAILING_PUNCTUATION = new Set([
	".",
	",",
	";",
	":",
	"!",
	"?",
	"'",
	"*",
	"_",
	"~",
]);

const CLOSING_BRACKETS: Record<string, string> = {
	")": "(",
	"]": "[",
	"}": "{",
};

function urlsIn(text: string): string[] {
	const urls: string[] = [];
	// `](` ends a Markdown link's text, which may itself be a URL, and starts
	// its target.
	const separated = text.replaceAll("](", "] (");
	for (const match of separated.matchAll(URL_PATTERN)) {
		const url = trimTrailing(match[0]);
		if (isHttpUrl(url)) urls.push(url);
	}
	return urls;
}

// Drops trailing punctuation, and closing brackets that have no opening one
// in the URL (as when the URL ends a Markdown link or is written in
// parentheses).
function trimTrailing(candidate: string): string {
	let url = candidate;
	while (url.length > 0) {
		const last = url.charAt(url.length - 1);
		if (TRAILING_PUNCTUATION.has(last)) {
			url = url.slice(0, -1);
			continue;
		}
		const opening = CLOSING_BRACKETS[last];
		if (opening !== undefined && count(url, last) > count(url, opening)) {
			url = url.slice(0, -1);
			continue;
		}
		break;
	}
	return url;
}

function count(text: string, char: string): number {
	let n = 0;
	for (const c of text) if (c === char) n++;
	return n;
}

function isHttpUrl(text: string): boolean {
	try {
		const url = new URL(text);
		return (
			(url.protocol === "http:" || url.protocol === "https:") &&
			url.hostname !== ""
		);
	} catch {
		return false;
	}
}

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/;

// The text with fenced code blocks and inline code spans blanked out.
function withoutCode(text: string): string {
	const lines = text.split("\n");
	const kept: string[] = [];
	let fence: string | undefined;
	for (const line of lines) {
		if (fence !== undefined) {
			const closing = new RegExp(`^ {0,3}${fence}${fence.charAt(0)}*\\s*$`);
			if (closing.test(line)) fence = undefined;
			kept.push("");
			continue;
		}
		const open = FENCE_OPEN.exec(line);
		const marker = open?.[1];
		// A backtick fence's info string has no backticks.
		if (
			marker !== undefined &&
			!(marker.startsWith("`") && (open?.[2] ?? "").includes("`"))
		) {
			fence = marker;
			kept.push("");
			continue;
		}
		kept.push(line);
	}
	return withoutCodeSpans(kept.join("\n"));
}

// A run of backticks opens a code span that the next run of the same length
// closes; a run without a closing one is literal text.
function withoutCodeSpans(text: string): string {
	const runs = [...text.matchAll(/`+/g)].map((match) => ({
		start: match.index,
		length: match[0].length,
	}));
	let result = "";
	let position = 0;
	for (let i = 0; i < runs.length; i++) {
		const open = runs[i];
		if (open === undefined || open.start < position) continue;
		const closeIndex = runs.findIndex(
			(run, j) => j > i && run.length === open.length,
		);
		const close = runs[closeIndex];
		if (close === undefined) continue;
		result += `${text.slice(position, open.start)} `;
		position = close.start + close.length;
		i = closeIndex;
	}
	return result + text.slice(position);
}
