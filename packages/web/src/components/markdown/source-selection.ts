import { type SourcePoint, sourceQuote } from "../../lib/source-range.ts";
import {
	SOURCE_LEAF_SELECTOR,
	SOURCE_ROOT_ATTRIBUTE,
	sourceOfRoot,
} from "./source-positions.ts";

type Side = "start" | "end";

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

type Boundary = { node: Node; offset: number };

// Whether the text between two points is blank.
function blankBetween(from: Boundary, to: Boundary): boolean {
	const range = (from.node.ownerDocument ?? document).createRange();
	range.setStart(from.node, from.offset);
	range.setEnd(to.node, to.offset);
	return range.toString().trim() === "";
}

// The root a range quotes and its ends within it. An end outside the root is
// moved to the root's edge when only blank text lies between them, as when a
// triple-click selection of the last paragraph ends after the root.
function rangeInRoot(
	range: Range,
): { root: Element; start: Boundary; end: Boundary } | null {
	let start: Boundary = {
		node: range.startContainer,
		offset: range.startOffset,
	};
	let end: Boundary = { node: range.endContainer, offset: range.endOffset };
	const startRoot = sourceRootOf(start.node);
	const endRoot = sourceRootOf(end.node);
	if (startRoot !== null && endRoot !== null && startRoot !== endRoot) {
		return null;
	}
	const root = startRoot ?? endRoot;
	if (root === null) return null;
	if (startRoot === null) {
		const edge = { node: root, offset: 0 };
		if (!blankBetween(start, edge)) return null;
		start = edge;
	}
	if (endRoot === null) {
		const edge = { node: root, offset: root.childNodes.length };
		if (!blankBetween(edge, end)) return null;
		end = edge;
	}
	return { root, start, end };
}

// The source quoted by a selection range within one `Markdown` rendered with
// positions, or null when the range is not in one or quotes nothing.
export function quoteOfRange(
	range: Range,
): { root: Element; quote: string } | null {
	const within = rangeInRoot(range);
	if (within === null) return null;
	const { root } = within;
	const source = sourceOfRoot(root);
	if (source === undefined) return null;
	const start = sourcePoint(
		root,
		within.start.node,
		within.start.offset,
		"start",
	);
	const end = sourcePoint(root, within.end.node, within.end.offset, "end");
	if (start === null || end === null) return null;
	const quote = sourceQuote(source, start, end);
	return quote === "" ? null : { root, quote };
}
