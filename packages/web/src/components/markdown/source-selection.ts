import { type SourcePoint, sourceQuote } from "../../lib/source-range.ts";
import {
	SOURCE_LEAF_SELECTOR,
	SOURCE_ROOT_ATTRIBUTE,
} from "./source-positions.ts";

type Side = "start" | "end";

// The source each `Markdown` root rendered with positions maps to.
const sources = new WeakMap<Element, string>();

export function registerSourceRoot(root: Element, source: string): () => void {
	sources.set(root, source);
	return () => {
		if (sources.get(root) === source) sources.delete(root);
	};
}

function numberAttribute(element: Element, name: string): number | undefined {
	const value = element.getAttribute(name);
	if (value === null || value === "") return undefined;
	const number = Number(value);
	return Number.isInteger(number) ? number : undefined;
}

function textBefore(container: Node, node: Node, offset: number): number {
	const range = (container.ownerDocument ?? document).createRange();
	range.setStart(container, 0);
	range.setEnd(node, offset);
	return range.toString().length;
}

// The point at `node` / `offset` inside `leaf`, or at its edge (`at`) when the
// point is not given.
function leafPoint(
	leaf: Element,
	point: { node: Node; offset: number } | { at: Side },
): SourcePoint | null {
	const start = numberAttribute(leaf, "data-source-start");
	const end = numberAttribute(leaf, "data-source-end");
	if (start === undefined || end === undefined) return null;
	const offsetIn = (container: Node) => {
		if ("at" in point) {
			return point.at === "start" ? 0 : (container.textContent ?? "").length;
		}
		return textBefore(container, point.node, point.offset);
	};
	switch (leaf.getAttribute("data-source-leaf")) {
		case "text":
			return {
				kind: "text",
				start,
				end,
				length: (leaf.textContent ?? "").length,
				offset: offsetIn(leaf),
			};
		case "code": {
			const bodyStart = numberAttribute(leaf, "data-source-body");
			const code = leaf.querySelector("pre code");
			// The language label and the copy button are outside the code.
			if (
				bodyStart === undefined ||
				code === null ||
				!("at" in point || code.contains(point.node))
			) {
				return { kind: "atomic", start, end };
			}
			return { kind: "code", start, end, bodyStart, offset: offsetIn(code) };
		}
		case "atomic":
			return { kind: "atomic", start, end };
		default:
			return null;
	}
}

function compareToEdge(leaf: Element, side: Side, node: Node, offset: number) {
	const range = (leaf.ownerDocument ?? document).createRange();
	if (side === "start") range.setStartBefore(leaf);
	else range.setStartAfter(leaf);
	range.collapse(true);
	return range.comparePoint(node, offset);
}

// Resolves one end of a selection inside `root` to a source point. A point
// between leaves moves to the start of the next leaf (start) or the end of
// the previous one (end).
export function sourcePoint(
	root: Element,
	node: Node,
	offset: number,
	side: Side,
): SourcePoint | null {
	const element = node instanceof Element ? node : node.parentElement;
	const leaf = element?.closest(SOURCE_LEAF_SELECTOR);
	if (leaf != null && root.contains(leaf)) {
		return leafPoint(leaf, { node, offset });
	}
	const leaves = [...root.querySelectorAll(SOURCE_LEAF_SELECTOR)];
	if (side === "start") {
		const next = leaves.find(
			(candidate) => compareToEdge(candidate, "start", node, offset) <= 0,
		);
		return next === undefined ? null : leafPoint(next, { at: "start" });
	}
	const previous = leaves.findLast(
		(candidate) => compareToEdge(candidate, "end", node, offset) >= 0,
	);
	return previous === undefined ? null : leafPoint(previous, { at: "end" });
}

export function sourceRootOf(node: Node): Element | null {
	const element = node instanceof Element ? node : node.parentElement;
	return element?.closest(`[${SOURCE_ROOT_ATTRIBUTE}]`) ?? null;
}

// The source quoted by a selection range within one `Markdown` rendered with
// positions, or null when the range is not in one or quotes nothing.
export function quoteOfRange(
	range: Range,
): { root: Element; quote: string } | null {
	const root = sourceRootOf(range.startContainer);
	if (root === null || sourceRootOf(range.endContainer) !== root) return null;
	const source = sources.get(root);
	if (source === undefined) return null;
	const start = sourcePoint(
		root,
		range.startContainer,
		range.startOffset,
		"start",
	);
	const end = sourcePoint(root, range.endContainer, range.endOffset, "end");
	if (start === null || end === null) return null;
	const quote = sourceQuote(source, start, end);
	return quote === "" ? null : { root, quote };
}
