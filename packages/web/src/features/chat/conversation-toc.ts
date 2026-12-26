// The table of contents of a conversation's main thread: its user messages,
// each with the headings of the replies that follow it.

// How many code points of a user message's first line its entry shows.
export const TOC_LABEL_CHARS = 40;

// How many levels of a reply's headings are listed below its user message.
export const TOC_HEADING_DEPTH = 3;

export const NO_TEXT_LABEL = "(no text)";

export type TocHeading = { level: number; text: string };

export type TocMessage =
	| { id: string; role: "user"; text: string }
	// `headings` are those of the reply's text, in order. `versions` is how
	// many versions of the reply there are, with itself.
	| {
			id: string;
			role: "assistant";
			headings: readonly TocHeading[];
			versions: number;
	  };

// A message, or the `heading`-th of a reply's headings (its index in the
// reply's `headings`).
export type TocTarget = { messageId: string; heading?: number };

export type TocItem = {
	key: string;
	target: TocTarget;
	label: string;
	// The full text, for a tooltip.
	title: string;
	// How many versions the reply right after a user message has, when there
	// are several.
	replyVersions?: number;
	children: TocItem[];
};

export function tocKey(target: TocTarget): string {
	return target.heading === undefined
		? `m:${target.messageId}`
		: `h:${target.messageId}:${target.heading}`;
}

// The first line of a user message's text that is not blank, cut to
// `TOC_LABEL_CHARS` code points.
export function userLabel(text: string): { label: string; title: string } {
	const title = text.trim();
	const line = title
		.split("\n")
		.map((l) => l.trim())
		.find((l) => l !== "");
	if (line === undefined) return { label: NO_TEXT_LABEL, title: NO_TEXT_LABEL };
	const chars = [...line];
	const label =
		chars.length > TOC_LABEL_CHARS
			? `${chars.slice(0, TOC_LABEL_CHARS).join("").trimEnd()}…`
			: line;
	return { label, title };
}

// A reply's headings as a tree: the shallowest heading level goes one level
// below the user message, a heading more than one level deeper than the one
// above it goes just one level below it, and headings deeper than
// `TOC_HEADING_DEPTH` are left out.
function headingItems(messageId: string, headings: readonly TocHeading[]) {
	const roots: TocItem[] = [];
	const open: { level: number; item: TocItem | null }[] = [];
	headings.forEach((heading, index) => {
		while (open.length > 0 && (open.at(-1)?.level ?? 0) >= heading.level) {
			open.pop();
		}
		const depth = open.length + 1;
		const parent = open.at(-1)?.item;
		// An entry left out leaves out the headings under it too.
		if (depth > TOC_HEADING_DEPTH || parent === null) {
			open.push({ level: heading.level, item: null });
			return;
		}
		const target = { messageId, heading: index };
		const text = heading.text.trim();
		const item: TocItem = {
			key: tocKey(target),
			target,
			label: text,
			title: text,
			children: [],
		};
		(parent === undefined ? roots : parent.children).push(item);
		open.push({ level: heading.level, item });
	});
	return roots;
}

// The entries of the messages of a thread, in order: user messages at the
// top level, and the headings of the replies under the user message they
// follow (at the top level before the first user message).
export function buildToc(messages: readonly TocMessage[]): TocItem[] {
	const items: TocItem[] = [];
	let current: TocItem | undefined;
	messages.forEach((message, index) => {
		if (message.role === "user") {
			const target = { messageId: message.id };
			current = {
				key: tocKey(target),
				target,
				...userLabel(message.text),
				children: [],
			};
			items.push(current);
		} else {
			const headings = headingItems(message.id, message.headings);
			(current?.children ?? items).push(...headings);
			if (
				current !== undefined &&
				messages[index - 1]?.role === "user" &&
				message.versions > 1
			) {
				current.replyVersions = message.versions;
			}
		}
	});
	return items;
}

// The entries in document order.
export function flattenToc(items: readonly TocItem[]): TocItem[] {
	return items.flatMap((item) => [item, ...flattenToc(item.children)]);
}
