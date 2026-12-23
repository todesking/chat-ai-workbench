import type { Page } from "@playwright/test";

// What an element looked like in a frame.
export type Frame = { text: string; top: number; scrollTop: number };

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
): Promise<() => Promise<Frame[]>> {
	await page.evaluate(async (selector) => {
		const record: { stopped: boolean; frames: Frame[] } = {
			stopped: false,
			frames: [],
		};
		window.e2eFrames = record;
		// Reads after the frame's layout effects and paint.
		const channel = new MessageChannel();
		let started = () => {};
		const firstRead = new Promise<void>((resolve) => {
			started = resolve;
		});
		channel.port1.onmessage = () => {
			if (record.stopped) return;
			const element = document.querySelector(selector);
			if (element !== null) {
				const frame = {
					text: element.textContent ?? "",
					top: element.getBoundingClientRect().top,
					scrollTop: element.scrollTop,
				};
				const last = record.frames.at(-1);
				if (
					last?.text !== frame.text ||
					last.top !== frame.top ||
					last.scrollTop !== frame.scrollTop
				) {
					record.frames.push(frame);
				}
			}
			started();
			requestAnimationFrame(next);
		};
		const next = () => channel.port2.postMessage(null);
		requestAnimationFrame(next);
		await firstRead;
	}, selector);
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
