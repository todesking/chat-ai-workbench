import type { Locator, Page } from "@playwright/test";
import { expect } from "./fixtures.ts";
import { mainThread } from "./ui.ts";

// How far from the very end a thread may be and still count as at its end
// (sub-pixel layout).
const END_SLACK_PX = 2;

export function distanceFromEnd(scroller: Locator): Promise<number> {
	return scroller.evaluate(
		(element) =>
			element.scrollHeight - element.scrollTop - element.clientHeight,
	);
}

export async function expectAtEnd(scroller: Locator): Promise<void> {
	await expect
		.poll(() => distanceFromEnd(scroller))
		.toBeLessThanOrEqual(END_SLACK_PX);
}

// The scroll position once it has stopped moving for a few frames (wheel
// scrolling may be animated).
export async function settledScrollTop(scroller: Locator): Promise<number> {
	return scroller.evaluate(
		(element) =>
			new Promise<number>((resolve) => {
				let last = element.scrollTop;
				let still = 0;
				const step = () => {
					if (element.scrollTop === last) still++;
					else still = 0;
					last = element.scrollTop;
					if (still >= 5) resolve(last);
					else requestAnimationFrame(step);
				};
				requestAnimationFrame(step);
			}),
	);
}

export async function wheel(page: Page, scroller: Locator, deltaY: number) {
	const box = await scroller.boundingBox();
	if (box === null) throw new Error("Not visible");
	await page.mouse.move(box.x + box.width / 2, box.y + box.height / 3);
	await page.mouse.wheel(0, deltaY);
}

// How far the top of `target` is from the top of the main thread.
export async function offsetInThread(
	page: Page,
	target: Locator,
): Promise<number> {
	const thread = await mainThread(page).boundingBox();
	const box = await target.boundingBox();
	if (thread === null || box === null) throw new Error("Not visible");
	return box.y - thread.y;
}

// The space between the thread's sticky header and a message scrolled to its
// start.
const BELOW_HEADER_PX = 16;

// How far the start of `target` is from where opening a conversation puts
// its last reply: just below the main thread's header.
export async function distanceFromHeader(
	page: Page,
	target: Locator,
): Promise<number> {
	const header = await mainThread(page).locator("header").first().boundingBox();
	const box = await target.boundingBox();
	if (header === null || box === null) throw new Error("Not visible");
	return box.y - (header.y + header.height) - BELOW_HEADER_PX;
}

export async function expectBelowHeader(
	page: Page,
	target: Locator,
): Promise<void> {
	await expect
		.poll(async () => Math.abs(await distanceFromHeader(page, target)))
		.toBeLessThanOrEqual(2);
}
