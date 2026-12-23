// The smallest size a diagram's text may be shrunk to.
export const MIN_TEXT_PX = 11;

function smallestTextPx(svg: SVGSVGElement): number | undefined {
	const walker = document.createTreeWalker(svg, NodeFilter.SHOW_TEXT);
	let smallest: number | undefined;
	while (walker.nextNode()) {
		const element = walker.currentNode.parentElement;
		if (
			element === null ||
			element.closest("style, title, desc") !== null ||
			walker.currentNode.nodeValue?.trim() === ""
		) {
			continue;
		}
		const size = Number.parseFloat(getComputedStyle(element).fontSize);
		if (size > 0 && (smallest === undefined || size < smallest)) {
			smallest = size;
		}
	}
	return smallest;
}

// Mermaid's SVG shrinks to its container's width without limit (`width: 100%`
// with its natural width as `max-width`). This gives it the width at which its
// smallest text is still readable as `min-width`, so that a container narrower
// than that scrolls. Text smaller than `MIN_TEXT_PX` is not shrunk at all.
export function limitShrinking(svg: SVGSVGElement): void {
	const { maxWidth } = svg.style;
	if (!maxWidth.endsWith("px")) return;
	const natural = Number.parseFloat(maxWidth);
	const text = smallestTextPx(svg);
	if (text === undefined || !(natural > 0)) return;
	svg.style.minWidth = `${natural * Math.min(1, MIN_TEXT_PX / text)}px`;
}
