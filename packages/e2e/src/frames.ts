import type { Page } from "@playwright/test";

// What an element looked like in a frame. `count` is the number of its
// descendants matching the recording's `count` selector (0 without one).
export type Frame = {
	text: string;
	top: number;
	height: number;
	scrollTop: number;
	count: number;
};

declare global {
	interface Window {
		e2eFrames?: { stopped: boolean; frames: Frame[] };
	}
}

// Records the first element matching the CSS `selector` in every frame the
// page shows (those without the element are left out), leaving out frames
// equal to the one before. Resolves once the first frame has been read (with
// or without the element), so that what is shown at that time is recorded,
// with the function that stops recording and gives the frames. One recording
// at a time, within one document.
export async function recordFrames(
	page: Page,
	selector: string,
	options: { count?: string } = {},
): Promise<() => Promise<Frame[]>> {
	await page.evaluate(
		async ({ selector, count }) => {
			const record: { stopped: boolean; frames: Frame[] } = {
				stopped: false,
				frames: [],
			};
			window.e2eFrames = record;
			let started = () => {};
			const firstRead = new Promise<void>((resolve) => {
				started = resolve;
			});
			const read = () => {
				if (record.stopped) return;
				const element = document.querySelector(selector);
				if (element !== null) {
					const { top, height } = element.getBoundingClientRect();
					const frame = {
						text: element.textContent ?? "",
						top,
						height,
						scrollTop: element.scrollTop,
						count:
							count === undefined ? 0 : element.querySelectorAll(count).length,
					};
					const last = record.frames.at(-1);
					if (
						last?.text !== frame.text ||
						last.top !== frame.top ||
						last.height !== frame.height ||
						last.scrollTop !== frame.scrollTop ||
						last.count !== frame.count
					) {
						record.frames.push(frame);
					}
				}
				started();
				requestAnimationFrame(next);
			};
			// Reads right before the frame is painted: a new observer is called in
			// the frame it is made in, after those of the page, which may still
			// correct what the last task has changed. A task after the frame could
			// read the changes of another one before they are corrected.
			const next = () => {
				const observer = new ResizeObserver(() => {
					observer.disconnect();
					read();
				});
				observer.observe(document.documentElement);
			};
			requestAnimationFrame(next);
			await firstRead;
		},
		{ selector, count: options.count },
	);
	return () =>
		page.evaluate(
			() =>
				new Promise<Frame[]>((resolve) => {
					// The last frame is recorded too.
					requestAnimationFrame(() =>
						setTimeout(() => {
							const record = window.e2eFrames;
							if (record === undefined) throw new Error("Not recording");
							record.stopped = true;
							resolve(record.frames);
						}, 0),
					);
				}),
		);
}
