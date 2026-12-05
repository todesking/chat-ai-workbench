import type { Html, Parent, PhrasingContent, Root, RootContent } from "mdast";

// Parents whose children are phrasing content: `html` nodes there are inline
// HTML, while those under the root, block quotes and list items are blocks.
const PHRASING_PARENTS = new Set<string>([
	"paragraph",
	"heading",
	"tableCell",
	"emphasis",
	"strong",
	"delete",
	"link",
	"linkReference",
]);

const BREAK = /^<br\s*\/?>$/i;
const STRONG_OPEN = /^<strong\s*>$/i;
const STRONG_CLOSE = /^<\/strong\s*>$/i;

function isHtml(node: RootContent, pattern: RegExp): node is Html {
	return node.type === "html" && pattern.test(node.value);
}

// The pairs of `<strong>` / `</strong>` among `children` (indices) that are
// neither nested nor inside an unclosed `<strong>`, and contain no other one.
function strongPairs(children: readonly RootContent[]): [number, number][] {
	const pairs: [number, number][] = [];
	const open: { index: number; hasInner: boolean }[] = [];
	children.forEach((child, index) => {
		if (isHtml(child, STRONG_OPEN)) {
			const top = open.at(-1);
			if (top !== undefined) top.hasInner = true;
			open.push({ index, hasInner: false });
		} else if (isHtml(child, STRONG_CLOSE)) {
			const start = open.pop();
			if (start === undefined) return;
			const top = open.at(-1);
			if (top !== undefined) top.hasInner = true;
			if (open.length === 0 && !start.hasInner) {
				pairs.push([start.index, index]);
			}
		}
	});
	// An unclosed `<strong>` leaves the pairs after it inside it.
	const unclosed = open[0];
	return unclosed === undefined
		? pairs
		: pairs.filter(([start]) => start < unclosed.index);
}

function replaceTags(children: RootContent[]): RootContent[] {
	const pairs = strongPairs(children);
	const result: RootContent[] = [];
	let index = 0;
	for (const [start, end] of pairs) {
		result.push(...children.slice(index, start).map(replaceBreak));
		const open = children[start];
		const close = children[end];
		const startPoint = open?.position?.start;
		const endPoint = close?.position?.end;
		result.push({
			type: "strong",
			// Only phrasing content appears between inline tags.
			children: children
				.slice(start + 1, end)
				.map(replaceBreak)
				.filter(isPhrasing),
			...(startPoint === undefined || endPoint === undefined
				? {}
				: { position: { start: startPoint, end: endPoint } }),
		});
		index = end + 1;
	}
	result.push(...children.slice(index).map(replaceBreak));
	return result;
}

const PHRASING_TYPES = new Set<string>([
	"break",
	"delete",
	"emphasis",
	"footnoteReference",
	"html",
	"image",
	"imageReference",
	"inlineCode",
	"inlineMath",
	"link",
	"linkReference",
	"strong",
	"text",
]);

function isPhrasing(node: RootContent): node is PhrasingContent {
	return PHRASING_TYPES.has(node.type);
}

function replaceBreak(node: RootContent): RootContent {
	if (!isHtml(node, BREAK)) return node;
	return node.position === undefined
		? { type: "break" }
		: { type: "break", position: node.position };
}

function transform(parent: Root | Parent): void {
	for (const child of parent.children) {
		if ("children" in child) transform(child);
	}
	if (PHRASING_PARENTS.has(parent.type)) {
		parent.children = replaceTags(parent.children);
	}
}

// Turns a few inline HTML tags into Markdown nodes instead of showing them as
// text: `<br>` (`<br/>`, `<br />`) into breaks and paired `<strong>` ...
// `</strong>` within one parent into strong. Other HTML stays text; raw HTML
// is never interpreted.
export function remarkHtmlTags() {
	return (tree: Root) => {
		transform(tree);
	};
}
