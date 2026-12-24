import type { Config } from "@caw/shared";
import type { Locator, Page } from "@playwright/test";
import {
	type ApiClient,
	createConversation,
	postedMessage,
	sendMessage,
	waitForConversation,
} from "./api.ts";
import type { FakeLlm } from "./fake-llm.ts";
import { expect, test, useServerConfig } from "./fixtures.ts";
import { CHECK_ANNOTATION } from "./scene-reporter.ts";
import type { TestServer } from "./server.ts";
import type { TestSite } from "./test-site.ts";
import { assistantMessages } from "./ui.ts";

const SIZES = {
	wide: { width: 1280, height: 900 },
	narrow: { width: 390, height: 844 },
};

export type View = `${"light" | "dark"}-${keyof typeof SIZES}`;

const ALL_VIEWS: readonly View[] = [
	"light-wide",
	"dark-wide",
	"light-narrow",
	"dark-narrow",
];

// The most an image's view may be made higher to show a whole element.
const MAX_GROWTH = 6000;

// Shown around the elements, so that what sticks out of them is seen.
const DEFAULT_MARGIN = 12;

// About what Chrome draws selections in on macOS; the headless browser has a
// near-black of its own that hides dark text.
const SELECTION_STYLE =
	"::selection { background-color: light-dark(#b3d7ff, #3f638b); }";

type ShotOptions = {
	// Shows only this element, all of it: the view is made higher while the
	// element is in a scrolling container with more to scroll, which loses the
	// scroll position. Without `of` and `around`, the whole view is shown.
	of?: Locator;
	// Shows the part of the view holding these elements, as it is. While a menu,
	// a select or a dialog is open, the rest of the page is hidden from
	// `getByRole`: give the open element and a `margin` reaching the rest.
	around?: readonly Locator[];
	// Shown on each side of the elements, in CSS pixels.
	margin?: number;
	// Two image pixels per CSS pixel, for thin lines and small text.
	zoom?: boolean;
};

// Takes an image once the page has settled, which does not tell that what the
// last action opens has appeared: wait for it before. `name` tells the images of a view
// apart (needed for the second one on).
export type Shot = (name?: string, options?: ShotOptions) => Promise<void>;

export type SceneContext = {
	page: Page;
	api: ApiClient;
	llm: FakeLlm;
	server: TestServer;
	site: TestSite;
	shot: Shot;
	view: View;
};

type SceneOptions = {
	// What to look for in the images, one sentence each.
	checks: readonly [string, ...string[]];
	views?: readonly View[];
	// The server's config.json, as for `useServerConfig`.
	config?: (llmURL: string) => Config;
};

// A screen to look at, `run` once per view with a fresh server: it brings the
// page into the state and takes the images with `shot`.
export function scene(
	name: string,
	{ checks, views = ALL_VIEWS, config }: SceneOptions,
	run: (context: SceneContext) => Promise<void>,
): void {
	test.describe(name, () => {
		if (config !== undefined) useServerConfig(config);
		for (const view of views) {
			test.describe(() => {
				test.use({
					viewport: view.endsWith("wide") ? SIZES.wide : SIZES.narrow,
					colorScheme: view.startsWith("dark") ? "dark" : "light",
					deviceScaleFactor: 2,
				});
				test(
					view,
					{
						annotation: checks.map((description) => ({
							type: CHECK_ANNOTATION,
							description,
						})),
					},
					async ({ page, api, llm, server, site }, testInfo) => {
						const pending = trackRequests(page);
						await styleSelections(page);
						const taken = new Set<string>();
						const shot: Shot = async (name = "", options = {}) => {
							if (taken.has(name)) {
								throw new Error(`Two images named "${name}" in a view`);
							}
							taken.add(name);
							await settled(page, pending);
							const body = await takeImage(page, pending, options);
							await testInfo.attach(name, { body, contentType: "image/png" });
						};
						await run({ page, api, llm, server, site, shot, view });
						if (taken.size === 0) throw new Error("The scene took no image");
					},
				);
			});
		}
	});
}

async function styleSelections(page: Page): Promise<void> {
	await page.addInitScript((css) => {
		document.addEventListener("DOMContentLoaded", () => {
			const style = document.createElement("style");
			style.textContent = css;
			document.head.append(style);
		});
	}, SELECTION_STYLE);
}

// The URLs the page is loading (event streams, which stay open, left out).
function trackRequests(page: Page): () => string[] {
	const pending = new Map<object, string>();
	page.on("request", (request) => {
		if (request.resourceType() === "eventsource") return;
		pending.set(request, request.url());
	});
	page.on("requestfinished", (request) => pending.delete(request));
	page.on("requestfailed", (request) => pending.delete(request));
	return () => [...pending.values()];
}

// Waits until nothing is loading, being drawn or moving, twice in a row
// (endless animations, such as spinners, are left out).
async function settled(page: Page, pending: () => string[]): Promise<void> {
	const reasonsNow = async () => [
		...pending().map((url) => `loading ${url}`),
		...(await page.evaluate(async () => {
			const scrollTops = () =>
				Array.from(document.querySelectorAll("*"), (e) => e.scrollTop);
			const before = scrollTops();
			// Rendering what has just arrived may start more loads.
			await new Promise<void>((resolve) =>
				requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
			);
			const reasons: string[] = [];
			const after = scrollTops();
			if (
				after.length !== before.length ||
				after.some((top, index) => top !== before[index])
			) {
				reasons.push("scrolling or changing");
			}
			if (document.fonts.status !== "loaded") reasons.push("loading fonts");
			if (Array.from(document.images).some((image) => !image.complete)) {
				reasons.push("loading images");
			}
			for (const animation of document.getAnimations()) {
				const end = animation.effect?.getComputedTiming().endTime;
				if (animation.playState === "running" && end !== Infinity) {
					reasons.push("animating");
				}
			}
			if (document.querySelector("code[data-language]:not(:has(span))")) {
				reasons.push("highlighting code");
			}
			if (document.body.textContent.includes("Drawing the diagram…")) {
				reasons.push("drawing a diagram");
			}
			return reasons;
		})),
		...pending().map((url) => `loading ${url}`),
	];
	const unsettled = async () => {
		const reasons = await reasonsNow();
		return reasons.length > 0 ? reasons : reasonsNow();
	};
	await expect
		.poll(unsettled, { message: "the page settles", timeout: 15_000 })
		.toEqual([]);
}

async function takeImage(
	page: Page,
	pending: () => string[],
	{ of, around, margin = DEFAULT_MARGIN, zoom = false }: ShotOptions,
): Promise<Buffer> {
	const size = viewportSize(page);
	const growth = of === undefined ? 0 : await growToShow(page, of);
	if (growth > 0) await settled(page, pending);
	const shown = of === undefined ? around : [of];
	const image = await page.screenshot({
		scale: zoom ? "device" : "css",
		clip:
			shown === undefined ? undefined : await boxAround(page, shown, margin),
		animations: "disabled",
	});
	if (growth > 0) await page.setViewportSize(size);
	return image;
}

function viewportSize(page: Page) {
	const size = page.viewportSize();
	if (size === null) throw new Error("The page has no viewport size");
	return size;
}

// Makes the view higher until no scrolling container around `element` has more
// to scroll, and returns by how much.
async function growToShow(page: Page, element: Locator): Promise<number> {
	let growth = 0;
	for (;;) {
		const hidden = await element.evaluate((e) => {
			let most = 0;
			for (let p = e.parentElement; p !== null; p = p.parentElement) {
				const { overflowY } = getComputedStyle(p);
				if (overflowY !== "auto" && overflowY !== "scroll") continue;
				most = Math.max(most, p.scrollHeight - p.clientHeight);
			}
			return most;
		});
		if (hidden === 0) return growth;
		growth += hidden;
		if (growth > MAX_GROWTH) {
			throw new Error("The element is too high, or its container has a limit");
		}
		const { width, height } = viewportSize(page);
		await page.setViewportSize({ width, height: height + hidden });
	}
}

async function boxAround(
	page: Page,
	locators: readonly Locator[],
	margin: number,
) {
	const view = viewportSize(page);
	const boxes = await Promise.all(
		locators.map(async (locator) => {
			const box = await locator.boundingBox();
			if (box === null) throw new Error(`Not visible: ${locator}`);
			return box;
		}),
	);
	const left = Math.min(...boxes.map((box) => box.x)) - margin;
	const top = Math.min(...boxes.map((box) => box.y)) - margin;
	const right = Math.max(...boxes.map((box) => box.x + box.width)) + margin;
	const bottom = Math.max(...boxes.map((box) => box.y + box.height)) + margin;
	const x = Math.max(0, left);
	const y = Math.max(0, top);
	return {
		x,
		y,
		width: Math.min(view.width, right) - x,
		height: Math.min(view.height, bottom) - y,
	};
}

// Opens a conversation whose first question got the finished `reply`, and
// returns the reply (its element and id) and the conversation's id.
export async function openReply(
	{ page, api, llm }: SceneContext,
	reply: string,
	{
		title = "Visual review",
		question = "Question",
		prepare,
	}: {
		title?: string;
		question?: string;
		// Adds to the conversation before it is opened.
		prepare?: (ids: {
			conversationId: string;
			replyId: string;
		}) => Promise<unknown>;
	} = {},
) {
	const { id: conversationId } = await createConversation(api, { title });
	llm.reply(reply);
	const posted = await sendMessage(api, conversationId, null, question);
	const replyId = postedMessage(posted, "assistant").id;
	await waitForConversation(api, conversationId);
	if (prepare !== undefined) {
		await prepare({ conversationId, replyId });
		await waitForConversation(api, conversationId);
	}
	await page.goto(`/c/${conversationId}`);
	const message = assistantMessages(page).first();
	await expect(message).toHaveAttribute("aria-busy", "false");
	return { conversationId, replyId, message };
}

// What the open tab of the generation details shows, whole when given as
// `of`; `details` is the side panel or the page around it.
export function generationTab(details: Locator): Locator {
	return details.getByRole("tabpanel").first().locator("> div");
}

// Scrolls the container of a table wider than it to the right end.
export async function scrollToRight(table: Locator): Promise<void> {
	await table.evaluate((element) => {
		element.parentElement?.scrollTo({ left: element.scrollWidth });
	});
}
