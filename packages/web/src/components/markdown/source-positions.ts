import type {
	ElementContent,
	Element as HastElement,
	Properties,
	Root,
} from "hast";
import { type MathDelimiterEdit, sourceOffset } from "./math-delimiters.ts";

// Attributes that tie rendered elements to the range of the Markdown source
// they come from (offsets into the whole source given to `Markdown`).
//
// - `data-source-start` / `data-source-end`: on every element with a position.
// - `data-source-leaf`: on the elements a selection boundary resolves to:
//   "text" (a span wrapping one text node), "atomic" (math, inline code,
//   images, citations and code blocks whose body cannot be mapped, quoted
//   whole) and
//   "code" (code blocks, with `data-source-body`, the offset of the code).
// - `data-source-root`: on the root of a `Markdown` rendered with positions.
export const SOURCE_ROOT_ATTRIBUTE = "data-source-root";
export const SOURCE_LEAF_SELECTOR = "[data-source-leaf]";

export type SourceLeafKind = "text" | "atomic" | "code";

type Options = {
	// The block being rendered (after `normalizeMathDelimiters`), its offset in
	// the whole source (before) and the edits that rewrote it, relative to that
	// offset (see `editsInRange`).
	source: string;
	offset: number;
	edits: readonly MathDelimiterEdit[];
};

function classesOf(element: HastElement): unknown[] {
	const className = element.properties.className;
	return Array.isArray(className) ? className : [];
}

function codeChild(pre: HastElement): HastElement | undefined {
	return pre.children.find(
		(child): child is HastElement =>
			child.type === "element" && child.tagName === "code",
	);
}

function isMathPre(element: HastElement): boolean {
	if (element.tagName !== "pre") return false;
	const code = codeChild(element);
	return code !== undefined && classesOf(code).includes("language-math");
}

function isInlineMath(element: HastElement): boolean {
	const classes = classesOf(element);
	return classes.includes("math-inline") || classes.includes("math-display");
}

function textOf(node: ElementContent): string {
	if (node.type === "text") return node.value;
	if (node.type === "element") return node.children.map(textOf).join("");
	return "";
}

function toSource(
	{ offset, edits }: Options,
	at: number,
	side: "start" | "end",
): number {
	return sourceOffset(edits, at, side) + offset;
}

function range(
	node: { position?: { start: { offset?: number }; end: { offset?: number } } },
	options: Options,
): { start: number; end: number } | undefined {
	const start = node.position?.start.offset;
	const end = node.position?.end.offset;
	if (start === undefined || end === undefined) return undefined;
	return {
		start: toSource(options, start, "start"),
		end: toSource(options, end, "end"),
	};
}

function sourceProperties(
	at: { start: number; end: number },
	leaf?: SourceLeafKind,
): Properties {
	return {
		dataSourceStart: at.start,
		dataSourceEnd: at.end,
		...(leaf === undefined ? {} : { dataSourceLeaf: leaf }),
	};
}

// The offset of a fenced code block's body, if the rendered code is the
// source text from there (indented blocks and fences inside indented
// containers lose their indentation).
function codeBodyStart(pre: HastElement, options: Options) {
	const { source } = options;
	const start = pre.position?.start.offset;
	const code = codeChild(pre);
	if (start === undefined || code === undefined) return undefined;
	const lineEnd = source.indexOf("\n", start);
	if (lineEnd === -1) return undefined;
	const bodyStart = lineEnd + 1;
	const text = textOf(code).replace(/\n$/, "");
	if (source.slice(bodyStart, bodyStart + text.length) !== text) {
		return undefined;
	}
	return toSource(options, bodyStart, "start");
}

// Math is wrapped so that the position survives rehype-katex, which replaces
// the math element with its output.
function wrapMath(
	element: HastElement,
	tagName: "span" | "div",
	options: Options,
): ElementContent {
	const at = range(element, options);
	if (at === undefined) return element;
	return {
		type: "element",
		tagName,
		properties: sourceProperties(at, "atomic"),
		children: [element],
	};
}

function annotate(parent: Root | HastElement, options: Options): void {
	parent.children = parent.children.map((child) => {
		if (child.type === "text") {
			const at = range(child, options);
			// Whitespace added between elements has no position.
			if (at === undefined) return child;
			return {
				type: "element",
				tagName: "span",
				properties: sourceProperties(at, "text"),
				children: [child],
			};
		}
		if (child.type !== "element") return child;
		if (isMathPre(child)) return wrapMath(child, "div", options);
		if (isInlineMath(child)) return wrapMath(child, "span", options);
		const at = range(child, options);
		if (child.tagName === "pre") {
			if (at === undefined) return child;
			const body = codeBodyStart(child, options);
			child.properties = {
				...child.properties,
				...(body === undefined
					? sourceProperties(at, "atomic")
					: { ...sourceProperties(at, "code"), dataSourceBody: body }),
			};
			return child;
		}
		if (
			child.tagName === "code" ||
			child.tagName === "img" ||
			child.tagName === "cite"
		) {
			if (at !== undefined) {
				child.properties = {
					...child.properties,
					...sourceProperties(at, "atomic"),
				};
			}
			return child;
		}
		if (at !== undefined) {
			child.properties = { ...child.properties, ...sourceProperties(at) };
		}
		annotate(child, options);
		return child;
	});
}

// A rehype plugin that adds the source range attributes above. It must run
// before rehype-katex.
export function rehypeSourcePositions(options: Options) {
	return (tree: Root) => {
		annotate(tree, options);
	};
}

// The `data-source-*` attributes of a hast element, for components that
// render it with other elements (code blocks).
export function sourceAttributes(
	element: HastElement | undefined,
): Record<`data-source-${string}`, string> {
	const attributes: Record<`data-source-${string}`, string> = {};
	if (element === undefined) return attributes;
	const names = {
		dataSourceStart: "data-source-start",
		dataSourceEnd: "data-source-end",
		dataSourceLeaf: "data-source-leaf",
		dataSourceBody: "data-source-body",
	} as const;
	for (const [property, attribute] of Object.entries(names)) {
		const value = element.properties[property];
		if (typeof value === "string" || typeof value === "number") {
			attributes[attribute] = String(value);
		}
	}
	return attributes;
}

// The source each `Markdown` root rendered with positions maps to (kept
// apart from the selection code, which is loaded lazily).
const sources = new WeakMap<Element, string>();

export function registerSourceRoot(root: Element, source: string): () => void {
	sources.set(root, source);
	return () => {
		if (sources.get(root) === source) sources.delete(root);
	};
}

export function sourceOfRoot(root: Element): string | undefined {
	return sources.get(root);
}
