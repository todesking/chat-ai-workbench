import type { Locator, Page } from "@playwright/test";

export type Point = { x: number; y: number };

// A viewport point inside the first (`start`) or last (`end`) character of
// `text` in the rendered text of `scope` (text nodes joined, so `text` may
// span elements), placed so that pressing there puts the caret before the
// first character or after the last one. With `after`, the first `text`
// after the start of `after` is taken. With `center`, the element holding
// that character is first scrolled to the middle of its scrolling containers
// (clear of sticky headers and composers).
export async function textPoint(
	scope: Locator,
	text: string,
	edge: "start" | "end",
	{ center = false, after }: { center?: boolean; after?: string } = {},
): Promise<Point> {
	return scope.evaluate(
		(root, { text, edge, center, after }) => {
			const walker = root.ownerDocument.createTreeWalker(
				root,
				NodeFilter.SHOW_TEXT,
			);
			const nodes: { node: Text; start: number }[] = [];
			let all = "";
			for (let node = walker.nextNode(); node; node = walker.nextNode()) {
				if (!(node instanceof Text)) continue;
				nodes.push({ node, start: all.length });
				all += node.data;
			}
			const from = after === undefined ? 0 : all.indexOf(after);
			const index = from === -1 ? -1 : all.indexOf(text, from);
			const char = edge === "start" ? index : index + text.length - 1;
			const entry = nodes.findLast((n) => n.start <= char);
			if (index === -1 || entry === undefined) {
				throw new Error(`Text not found: ${text}`);
			}
			if (center) entry.node.parentElement?.scrollIntoView({ block: "center" });
			const range = root.ownerDocument.createRange();
			range.setStart(entry.node, char - entry.start);
			range.setEnd(entry.node, char - entry.start + 1);
			const rect = range.getClientRects()[0] ?? range.getBoundingClientRect();
			const inset = rect.width / 4;
			return {
				x: edge === "start" ? rect.left + inset : rect.right - inset,
				y: rect.top + rect.height / 2,
			};
		},
		{ text, edge, center, after },
	);
}

// Selects from the start of `from` to the end of `to` in `scope` by dragging
// with the mouse, with `from` scrolled to the middle of the view. `onDrag`
// runs while the button is still pressed.
export async function dragSelect(
	page: Page,
	scope: Locator,
	from: string,
	to: string,
	onDrag?: () => Promise<void>,
): Promise<void> {
	const start = await textPoint(scope, from, "start", { center: true });
	const end = await textPoint(scope, to, "end", { after: from });
	await page.mouse.move(start.x, start.y);
	await page.mouse.down();
	await page.mouse.move(end.x, end.y, { steps: 8 });
	await onDrag?.();
	await page.mouse.up();
}

export async function clearSelection(page: Page): Promise<void> {
	await page.evaluate(() => document.getSelection()?.removeAllRanges());
}

export async function selectedText(page: Page): Promise<string> {
	return page.evaluate(() => document.getSelection()?.toString() ?? "");
}

// The bounding box of the current selection in the viewport.
export async function selectionBox(page: Page) {
	return page.evaluate(() => {
		const selection = document.getSelection();
		if (selection === null || selection.rangeCount === 0) return null;
		const { x, y, width, height } = selection
			.getRangeAt(0)
			.getBoundingClientRect();
		return { x, y, width, height };
	});
}

// Resolves after the page has rendered two more frames, so that updates
// triggered by earlier events have been applied.
export async function nextFrames(page: Page): Promise<void> {
	await page.evaluate(
		() =>
			new Promise<void>((resolve) =>
				requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
			),
	);
}
