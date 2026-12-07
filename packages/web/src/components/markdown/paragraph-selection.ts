// Triple-click selection of paragraphs containing inline math. Chromium ends
// (and starts) a paragraph at any block-level box, including those inside
// KaTeX's output, so its paragraph selection stops at the math.

const MATH_SELECTOR = ".katex";

type Token = { kind: "atom"; node: Node } | { kind: "break" };

function displayOf(element: Element): string {
	const view = element.ownerDocument.defaultView;
	return view === null ? "" : view.getComputedStyle(element).display;
}

function isBlockLevel(display: string): boolean {
	return (
		display !== "" &&
		display !== "none" &&
		display !== "contents" &&
		!display.startsWith("inline")
	);
}

// The inline content of `parent` in document order: text nodes and math as
// atoms, with a break at each `<br>` and around each block-level element.
function collect(parent: Node, tokens: Token[]): Token[] {
	for (const child of parent.childNodes) {
		if (child.nodeType === Node.TEXT_NODE) {
			tokens.push({ kind: "atom", node: child });
			continue;
		}
		if (!(child instanceof Element)) continue;
		if (child.matches(MATH_SELECTOR)) {
			tokens.push({ kind: "atom", node: child });
			continue;
		}
		if (child.tagName === "BR") {
			tokens.push({ kind: "break" });
			continue;
		}
		const display = displayOf(child);
		if (display === "none") continue;
		const block = isBlockLevel(display);
		if (block) tokens.push({ kind: "break" });
		collect(child, tokens);
		if (block) tokens.push({ kind: "break" });
	}
	return tokens;
}

function isBlank(node: Node): boolean {
	return (
		node.nodeType === Node.TEXT_NODE && (node.textContent ?? "").trim() === ""
	);
}

// The node to find the paragraph from: the clicked inline element, or the
// start of the browser's paragraph selection when a block was clicked (blank
// space next to a line, or a line moved under the pointer between clicks).
function anchorOf(target: Element, selected: Range | null): Node | null {
	const math = target.closest(MATH_SELECTOR);
	if (math !== null) return math;
	if (!isBlockLevel(displayOf(target))) return target;
	if (selected === null) return null;
	const container = selected.startContainer;
	const node =
		container.nodeType === Node.TEXT_NODE
			? container
			: (container.childNodes[selected.startOffset] ?? container);
	const element = node instanceof Element ? node : node.parentElement;
	const nodeMath = element?.closest(MATH_SELECTOR);
	if (nodeMath != null) return nodeMath;
	if (node instanceof Element && isBlockLevel(displayOf(node))) return null;
	return node;
}

// The paragraph clicked at `target` within `root`, from its first character
// to its last, when it contains inline math and holds all the text of the
// browser's selection `selected`; null otherwise.
export function mathParagraphRange(
	root: Element,
	target: Element,
	selected: Range | null = null,
): Range | null {
	const anchor = anchorOf(target, selected);
	if (anchor === null || !root.contains(anchor) || anchor === root) {
		return null;
	}
	let block = anchor.parentElement;
	while (block !== null && block !== root && !isBlockLevel(displayOf(block))) {
		block = block.parentElement;
	}
	if (block === null) return null;

	const tokens = collect(block, []);
	const index = tokens.findIndex(
		(token) => token.kind === "atom" && anchor.contains(token.node),
	);
	if (index === -1) return null;
	let first = index;
	while (tokens[first - 1]?.kind === "atom") first -= 1;
	let last = index;
	while (tokens[last + 1]?.kind === "atom") last += 1;
	const atoms = tokens
		.slice(first, last + 1)
		.flatMap((token) => (token.kind === "atom" ? [token.node] : []));
	if (!atoms.some((node) => node instanceof Element)) return null;
	const start = atoms.find((node) => !isBlank(node));
	const end = atoms.findLast((node) => !isBlank(node));
	if (start === undefined || end === undefined) return null;

	const range = root.ownerDocument.createRange();
	if (start.nodeType === Node.TEXT_NODE) range.setStart(start, 0);
	else range.setStartBefore(start);
	if (end.nodeType === Node.TEXT_NODE) {
		range.setEnd(end, (end.textContent ?? "").length);
	} else {
		range.setEndAfter(end);
	}
	if (selected !== null && extendsBeyond(selected, range)) return null;
	return range;
}

// Whether `selected` has text outside `paragraph`, as a triple-click drag over
// several paragraphs does (a paragraph's selection may end at the next one).
function extendsBeyond(selected: Range, paragraph: Range): boolean {
	const gap = paragraph.cloneRange();
	if (selected.compareBoundaryPoints(Range.START_TO_START, paragraph) < 0) {
		gap.setStart(selected.startContainer, selected.startOffset);
		gap.setEnd(paragraph.startContainer, paragraph.startOffset);
		if (gap.toString().trim() !== "") return true;
	}
	if (selected.compareBoundaryPoints(Range.END_TO_END, paragraph) > 0) {
		gap.setStart(paragraph.endContainer, paragraph.endOffset);
		gap.setEnd(selected.endContainer, selected.endOffset);
		if (gap.toString().trim() !== "") return true;
	}
	return false;
}

// Makes triple-clicks in `root` select a paragraph with inline math whole.
export function listenToTripleClicks(root: HTMLElement): () => void {
	const onClick = (event: MouseEvent) => {
		if (event.detail < 3 || !(event.target instanceof Element)) return;
		const selection = root.ownerDocument.getSelection();
		if (selection === null) return;
		const selected = selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
		const range = mathParagraphRange(root, event.target, selected);
		if (range === null) return;
		selection.setBaseAndExtent(
			range.startContainer,
			range.startOffset,
			range.endContainer,
			range.endOffset,
		);
	};
	root.addEventListener("click", onClick);
	return () => root.removeEventListener("click", onClick);
}
