import type { Element, Root } from "hast";

const OPENING_FENCE = /^[ \t]*(`{3,}|~{3,})/;
// Container prefixes (indentation, blockquote markers) come before it.
const CLOSING_FENCE = /^[ \t>]*(`{3,}|~{3,})[ \t]*$/;

// Whether the source of a code block (from its start to its end) is a fenced
// block still waiting for its closing fence, as while a message streams in.
export function isOpenFence(text: string): boolean {
	const opening = OPENING_FENCE.exec(text)?.[1];
	if (opening === undefined) return false;
	const lines = text.split("\n");
	if (lines.length < 2) return true;
	const closing = CLOSING_FENCE.exec(lines.at(-1) ?? "")?.[1];
	return !(
		closing !== undefined &&
		closing[0] === opening[0] &&
		closing.length >= opening.length
	);
}

function visit(node: Root | Element, source: string): void {
	for (const child of node.children) {
		if (child.type !== "element") continue;
		if (child.tagName === "pre") {
			const start = child.position?.start.offset;
			const end = child.position?.end.offset;
			if (
				start !== undefined &&
				end !== undefined &&
				isOpenFence(source.slice(start, end))
			) {
				child.properties = { ...child.properties, dataFenceOpen: true };
			}
			continue;
		}
		visit(child, source);
	}
}

// A rehype plugin that marks the `pre` elements of fenced code blocks without
// a closing fence with `dataFenceOpen`. `source` is the Markdown rendered.
export function rehypeCodeFences({ source }: { source: string }) {
	return (tree: Root) => {
		visit(tree, source);
	};
}
