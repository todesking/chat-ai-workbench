import type {
	ElementContent,
	Element as HastElement,
	Properties,
	Root,
	Text,
} from "hast";

// A range of the source (as given to `Markdown`) to highlight. Clicking it
// calls `onOpenMark` with its `id`; `label` is its accessible name.
export type SourceMark = {
	start: number;
	end: number;
	id: string;
	label: string;
};

// On the elements that open a mark when clicked: `mark` elements, display
// math, code blocks (with `data-mark-label`) and their buttons.
export const MARK_ID_ATTRIBUTE = "data-mark-id";

type Options = {
	// Later marks take precedence where marks overlap.
	marks: readonly SourceMark[];
	// The offset of the block being rendered in the whole source.
	offset: number;
};

const MARK_CLASSES = [
	"cursor-pointer",
	"rounded-xs",
	"bg-highlight",
	"box-decoration-clone",
	"text-current",
	"hover:bg-highlight-strong",
];

// Elements that may sit inside a `mark` element.
const INLINE = new Set([
	"a",
	"abbr",
	"b",
	"cite",
	"code",
	"del",
	"em",
	"i",
	"img",
	"kbd",
	"s",
	"span",
	"strong",
	"sub",
	"sup",
	"u",
]);

function numberProperty(
	element: HastElement,
	name: string,
): number | undefined {
	const value = element.properties[name];
	return typeof value === "number" ? value : undefined;
}

function leafOf(node: ElementContent) {
	if (node.type !== "element") return undefined;
	const kind = node.properties.dataSourceLeaf;
	const start = numberProperty(node, "dataSourceStart");
	const end = numberProperty(node, "dataSourceEnd");
	if (typeof kind !== "string" || start === undefined || end === undefined) {
		return undefined;
	}
	return { element: node, kind, start, end };
}

function newestOverlapping(
	marks: readonly SourceMark[],
	start: number,
	end: number,
): SourceMark | undefined {
	return marks.findLast((mark) => mark.start < end && mark.end > start);
}

type Assigned = Map<ElementContent, SourceMark>;

// Splits a text leaf at the ends of the marks within it, when its text is
// the source as written; otherwise the whole leaf goes to the newest mark.
function splitText(
	leaf: HastElement,
	start: number,
	end: number,
	marks: readonly SourceMark[],
	assigned: Assigned,
): ElementContent[] {
	const relevant = marks.filter((mark) => mark.start < end && mark.end > start);
	if (relevant.length === 0) return [leaf];
	const text = leaf.children[0];
	if (
		leaf.children.length !== 1 ||
		text?.type !== "text" ||
		text.value.length !== end - start
	) {
		const mark = relevant.at(-1);
		if (mark !== undefined) assigned.set(leaf, mark);
		return [leaf];
	}
	const cuts = [
		...new Set([
			start,
			...relevant
				.flatMap((mark) => [mark.start, mark.end])
				.filter((at) => at > start && at < end),
			end,
		]),
	].sort((a, b) => a - b);
	const pieces: { start: number; end: number; mark?: SourceMark }[] = [];
	for (let index = 1; index < cuts.length; index++) {
		const from = cuts[index - 1] ?? start;
		const to = cuts[index] ?? end;
		const mark = newestOverlapping(relevant, from, to);
		const last = pieces.at(-1);
		if (last !== undefined && last.mark === mark) last.end = to;
		else pieces.push({ start: from, end: to, mark });
	}
	return pieces.map((piece) => {
		const child: Text = {
			type: "text",
			value: text.value.slice(piece.start - start, piece.end - start),
		};
		const element: HastElement = {
			type: "element",
			tagName: "span",
			properties: {
				...leaf.properties,
				dataSourceStart: piece.start,
				dataSourceEnd: piece.end,
			},
			children: [child],
		};
		if (piece.mark !== undefined) assigned.set(element, piece.mark);
		return element;
	});
}

// Splits the text leaves and assigns each leaf the mark it belongs to.
function assignLeaves(
	nodes: readonly ElementContent[],
	marks: readonly SourceMark[],
	assigned: Assigned,
): ElementContent[] {
	return nodes.flatMap((child): ElementContent[] => {
		if (child.type !== "element") return [child];
		const leaf = leafOf(child);
		if (leaf === undefined) {
			child.children = assignLeaves(child.children, marks, assigned);
			return [child];
		}
		if (leaf.kind === "text") {
			return splitText(child, leaf.start, leaf.end, marks, assigned);
		}
		const mark = newestOverlapping(marks, leaf.start, leaf.end);
		if (mark !== undefined) assigned.set(child, mark);
		return [child];
	});
}

function isBlockLeaf(element: HastElement): boolean {
	return (
		(element.tagName === "pre" || element.tagName === "div") &&
		leafOf(element) !== undefined
	);
}

type Context = {
	assigned: Assigned;
	uniform: Map<ElementContent, SourceMark | null>;
	// Marks whose first element in this block has been made focusable.
	focused: Set<string>;
	offset: number;
};

// The mark that all of an inline node belongs to, if one does.
function uniformMark(
	node: ElementContent,
	context: Context,
): SourceMark | null {
	if (node.type !== "element" || !INLINE.has(node.tagName)) return null;
	const cached = context.uniform.get(node);
	if (cached !== undefined) return cached;
	let result: SourceMark | null = context.assigned.get(node) ?? null;
	if (result === null && leafOf(node) === undefined) {
		for (const child of node.children) {
			const mark = uniformMark(child, context);
			if (mark === null || (result !== null && mark !== result)) {
				result = null;
				break;
			}
			result = mark;
		}
	}
	context.uniform.set(node, result);
	return result;
}

// The properties that make the first element of a mark (in the block where
// it starts) focusable and named.
function focusProperties(mark: SourceMark, context: Context): Properties {
	if (context.focused.has(mark.id) || mark.start < context.offset) return {};
	context.focused.add(mark.id);
	return { role: "button", tabIndex: 0, ariaLabel: mark.label };
}

function classesOf(element: HastElement): string[] {
	const className = element.properties.className;
	return Array.isArray(className) ? className.map(String) : [];
}

function markBlock(element: HastElement, mark: SourceMark, context: Context) {
	if (element.tagName === "pre") {
		// Rendered by `CodeBlock`, which shows the mark as a frame with a button.
		context.focused.add(mark.id);
		element.properties = {
			...element.properties,
			dataMarkId: mark.id,
			dataMarkLabel: mark.label,
		};
		return;
	}
	element.properties = {
		...element.properties,
		className: [...classesOf(element), ...MARK_CLASSES],
		dataMarkId: mark.id,
		...focusProperties(mark, context),
	};
}

function markElement(
	mark: SourceMark,
	nodes: ElementContent[],
	context: Context,
): HastElement {
	return {
		type: "element",
		tagName: "mark",
		properties: {
			className: MARK_CLASSES,
			dataMarkId: mark.id,
			...focusProperties(mark, context),
		},
		children: nodes,
	};
}

// Wraps the runs of inline children that belong to one mark in a `mark`
// element, top down, so that a run is wrapped as high up as it can be.
function wrapRuns(
	nodes: readonly ElementContent[],
	context: Context,
): ElementContent[] {
	const children: ElementContent[] = [];
	let run: ElementContent[] = [];
	let runMark: SourceMark | null = null;
	for (const child of nodes) {
		const mark = uniformMark(child, context);
		if (mark !== null && mark === runMark) {
			run.push(child);
			continue;
		}
		if (runMark !== null) children.push(markElement(runMark, run, context));
		run = [child];
		runMark = mark;
		if (mark !== null) continue;
		if (child.type === "element") {
			const blockMark = context.assigned.get(child);
			if (isBlockLeaf(child)) {
				if (blockMark !== undefined) markBlock(child, blockMark, context);
			} else if (leafOf(child) === undefined) {
				child.children = wrapRuns(child.children, context);
			}
		}
		children.push(child);
	}
	if (runMark !== null) children.push(markElement(runMark, run, context));
	return children;
}

// Applies `transform` to the children of the root (which hold no doctype in
// trees made from Markdown).
function transformRoot(
	tree: Root,
	transform: (nodes: readonly ElementContent[]) => ElementContent[],
): void {
	const doctypes = tree.children.filter((child) => child.type === "doctype");
	const content = tree.children.filter(
		(child): child is ElementContent => child.type !== "doctype",
	);
	tree.children = [...doctypes, ...transform(content)];
}

// A rehype plugin that highlights the marks' ranges with `mark` elements. It
// runs on the tree annotated by `rehypeSourcePositions`:
//
// - Text leaves whose text is their source as written are split at the ends
//   of the marks, each part keeping its own source range; other text leaves
//   (escapes, character references) and atomic leaves are taken whole.
// - Code blocks get `data-mark-id` / `data-mark-label` (see `CodeBlock`).
// - Where marks overlap, the later one wins.
export function rehypeSourceMarks({ marks, offset }: Options) {
	return (tree: Root) => {
		if (marks.length === 0) return;
		const assigned: Assigned = new Map();
		transformRoot(tree, (nodes) => assignLeaves(nodes, marks, assigned));
		if (assigned.size === 0) return;
		const context: Context = {
			assigned,
			uniform: new Map(),
			focused: new Set(),
			offset,
		};
		transformRoot(tree, (nodes) => wrapRuns(nodes, context));
	};
}

function hasSelection(document: Document): boolean {
	const selection = document.getSelection();
	return (
		selection !== null && selection.rangeCount > 0 && !selection.isCollapsed
	);
}

// Calls `open` with the id of a mark clicked in `root` (unless the click ends
// or follows a selection, or is on a link or another button in the mark) or
// activated with the keyboard.
export function listenToMarks(
	root: HTMLElement,
	open: (id: string) => void,
): () => void {
	const document = root.ownerDocument;
	let selectedOnPress = false;
	const markOf = (target: EventTarget | null) => {
		if (!(target instanceof Element)) return null;
		const mark = target.closest(`[${MARK_ID_ATTRIBUTE}]`);
		if (mark === null || !root.contains(mark)) return null;
		const control = target.closest("a, button");
		if (control !== null && control !== mark && root.contains(control)) {
			return null;
		}
		return mark;
	};
	const onPointerDown = () => {
		selectedOnPress = hasSelection(document);
	};
	const onClick = (event: MouseEvent) => {
		const selected = selectedOnPress;
		selectedOnPress = false;
		const mark = markOf(event.target);
		const id = mark?.getAttribute(MARK_ID_ATTRIBUTE);
		if (mark == null || id == null) return;
		if (mark.tagName !== "BUTTON" && (selected || hasSelection(document))) {
			return;
		}
		open(id);
	};
	const onKeyDown = (event: KeyboardEvent) => {
		if (event.key !== "Enter" && event.key !== " ") return;
		const target = event.target;
		if (
			!(target instanceof Element) ||
			target.tagName === "BUTTON" ||
			target.getAttribute("role") !== "button" ||
			!root.contains(target)
		) {
			return;
		}
		const id = target.getAttribute(MARK_ID_ATTRIBUTE);
		if (id === null) return;
		event.preventDefault();
		open(id);
	};
	root.addEventListener("pointerdown", onPointerDown, true);
	root.addEventListener("click", onClick);
	root.addEventListener("keydown", onKeyDown);
	return () => {
		root.removeEventListener("pointerdown", onPointerDown, true);
		root.removeEventListener("click", onClick);
		root.removeEventListener("keydown", onKeyDown);
	};
}
