// Reproduces, with DOM operations only, how React's inline runtime ($RC /
// $RV, $RS) moves content streamed after the shell (`div[hidden]#S:n`) into
// its Suspense boundary (`template#B:n`) or placeholder (`template#P:n`).
// Without it the content stays hidden, and Readability ignores it.
// Takes the document only: this module must not import jsdom.

const COMMENT_NODE = 8;

function isComment(node: Node): node is Comment {
	return node.nodeType === COMMENT_NODE;
}

function commentData(node: Node): string | undefined {
	return isComment(node) ? node.data : undefined;
}

function isBoundaryStart(data: string | undefined): boolean {
	return data === "$" || data === "$?" || data === "$!" || data === "$~";
}

function completeBoundary(marker: Element, segment: Element): void {
	const parent = marker.parentNode;
	if (parent === null) return;
	const start = marker.previousSibling;
	segment.remove();
	let depth = 0;
	let node: Node | null = marker;
	while (node !== null) {
		const data = commentData(node);
		if (data === "/$") {
			if (depth === 0) break;
			depth--;
		} else if (isBoundaryStart(data)) {
			depth++;
		}
		const next: Node | null = node.nextSibling;
		parent.removeChild(node);
		node = next;
	}
	while (segment.firstChild !== null) {
		parent.insertBefore(segment.firstChild, node);
	}
	if (start !== null && isComment(start)) start.data = "$";
}

function replacePlaceholder(placeholder: Element, segment: Element): void {
	const parent = placeholder.parentNode;
	if (parent === null) return;
	segment.remove();
	while (segment.firstChild !== null) {
		parent.insertBefore(segment.firstChild, placeholder);
	}
	placeholder.remove();
}

export function revealStreamedContent(document: Document): void {
	for (const segment of document.querySelectorAll('div[hidden][id^="S:"]')) {
		const id = segment.id.slice("S:".length);
		const marker = document.getElementById(`B:${id}`);
		if (marker !== null) {
			completeBoundary(marker, segment);
			continue;
		}
		const placeholder = document.getElementById(`P:${id}`);
		if (placeholder !== null && placeholder.localName === "template") {
			replacePlaceholder(placeholder, segment);
		}
	}
}
