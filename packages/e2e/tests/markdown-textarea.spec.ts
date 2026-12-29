import type { Locator, Page } from "@playwright/test";
import { createProject } from "../src/api.ts";
import { expect, test } from "../src/fixtures.ts";
import { nextFrames } from "../src/selection.ts";
import {
	animationsFinished,
	composer,
	openComposerSettings,
} from "../src/ui.ts";

// The boxes that color their text as Markdown, drawing it in a layer over a
// textarea whose own text is transparent.

const TEXT = `# 見出し Heading with **bold**, _italic_ and \`code\`

- a list item that is long enough to go on in the next line of a wide box, and in several lines of a narrow one, as AVAST. To. "Ty" does
  1. nested	with a tab${" ".repeat(12)}and spaces
- [a link](https://example.com/a/path/to/${"very-long-segment/".repeat(12)}?query=${"0123456789".repeat(12)}#end)

\`\`\`ts
const greeting = "こんにちは"; // comment
\`\`\`

日本語の文章は、単語の間に空白が無いので、どの文字の間でも折り返せる。ただし、句読点や「かぎ括弧」は行の始めや終わりに置けないことがある。**太字**と\`コード\`も混ぜる。👩‍👩‍👧 é

> a quote${" ".repeat(150)}
`;

function layerOf(field: Locator): Locator {
	return field.locator("xpath=following-sibling::*");
}

async function openInstructions(page: Page, id: string): Promise<Locator> {
	await page.goto(`/p/${id}?tab=system-prompt`);
	return page.getByRole("textbox", { name: "Instructions" });
}

// The width and height of the text and how far it is scrolled, in the textarea
// and in the layer.
function geometry(field: Locator) {
	return field.evaluate((element) => {
		const layer = element.nextElementSibling;
		const content = layer?.firstElementChild;
		if (!(content instanceof HTMLElement)) throw new Error("No layer");
		return {
			field: [element.clientWidth, element.scrollHeight, element.scrollTop],
			layer: [
				content.offsetWidth,
				// A short text leaves room in the box.
				Math.max(content.offsetHeight, element.clientHeight),
				layer?.scrollTop,
			],
		};
	});
}

// The most that a color channel of a pixel differs between two images.
function mostDifferent(page: Page, images: Buffer[]): Promise<number> {
	return page.evaluate(
		async (images) => {
			const [a, b] = await Promise.all(
				images.map(async (data) => {
					const image = new Image();
					image.src = `data:image/png;base64,${data}`;
					await image.decode();
					const canvas = document.createElement("canvas");
					canvas.width = image.width;
					canvas.height = image.height;
					const context = canvas.getContext("2d");
					context?.drawImage(image, 0, 0);
					return context?.getImageData(0, 0, image.width, image.height).data;
				}),
			);
			if (a === undefined || b === undefined || a.length !== b.length) {
				throw new Error("Cannot compare the images");
			}
			return a.reduce(
				(most, value, index) =>
					Math.max(most, Math.abs(value - (b[index] ?? 0))),
				0,
			);
		},
		images.map((image) => image.toString("base64")),
	);
}

// Letters a pixel away from each other differ by more. The same letters may
// still be drawn a fraction of a pixel apart, as the colors divide the text
// into runs.
const MOVED = 128;

// Expects the layer to draw the text where the textarea would draw it.
async function expectSameText(page: Page, field: Locator): Promise<void> {
	await expect(async () => {
		// Moving to the caret takes some frames.
		const before = await geometry(field);
		await nextFrames(page);
		const { field: own, layer } = await geometry(field);
		expect(own).toEqual(before.field);
		// Each is rounded in its own way.
		for (const [index, value] of own.entries()) {
			expect(Math.abs(value - (layer[index] ?? 0))).toBeLessThanOrEqual(1);
		}
	}).toPass();
	const draw = async (css: string) => {
		const style = await page.addStyleTag({
			content: `textarea { caret-color: transparent !important; resize: none !important; } ${css}`,
		});
		const image = await field.screenshot({ animations: "disabled" });
		await style.evaluate((element) => {
			if (element instanceof Element) element.remove();
		});
		return image;
	};
	const byLayer = await draw(
		"[data-slot=textarea-layer] span { color: inherit !important; }",
	);
	const byField = await draw(
		`[data-slot=textarea-layer] { visibility: hidden; }
		textarea { -webkit-text-fill-color: currentColor !important; mask: none !important; }`,
	);
	const withoutText = await draw(
		`[data-slot=textarea-layer] { visibility: hidden; }
		textarea { -webkit-text-fill-color: transparent !important; }`,
	);
	expect(await mostDifferent(page, [withoutText, byField])).toBeGreaterThan(
		MOVED,
	);
	expect(await mostDifferent(page, [byLayer, byField])).toBeLessThan(MOVED);
}

// Lines that end close to the box's edge at some width or other.
const WRAPPING = [
	"# Title",
	"日本語の文章は単語の間に空白が無いのでどの文字の間でも折り返せるという性質を持っている".repeat(
		6,
	),
	...Array.from(
		{ length: 40 },
		(_, index) =>
			`- item ${index} ${"some words of different lengths that wrap around the box somewhere ".repeat(1 + (index % 4))}${"x".repeat(index)}`,
	),
	"",
];

// The lines the layer does not have at the height where the textarea has them,
// as an empty list or the first of them. A copy of the textarea with the text
// before a line tells the line's height.
function firstMovedLine(field: Locator): Promise<string[]> {
	return field.evaluate(async (element) => {
		for (let i = 0; i < 2; i++) {
			await new Promise((resolve) => requestAnimationFrame(resolve));
		}
		const content = element.nextElementSibling?.firstElementChild;
		const copy = element.cloneNode();
		if (
			!(element instanceof HTMLTextAreaElement) ||
			!(copy instanceof HTMLTextAreaElement) ||
			!(content instanceof HTMLElement)
		) {
			throw new Error("No layer");
		}
		const lines = element.value.split("\n");
		// With the scrollbar of the textarea, if there is one.
		copy.style.cssText =
			"position: absolute; min-height: 0; height: 10px; overflow-y: scroll; visibility: hidden";
		element.after(copy);
		// Some of them, as one that wraps elsewhere moves those after it.
		const measured = lines.map((_, index) => {
			if (index % 10 !== 0 && index !== lines.length - 1) return undefined;
			copy.value = lines.slice(0, index + 1).join("\n");
			return copy.scrollHeight;
		});
		copy.remove();
		const { paddingBottom } = getComputedStyle(content);
		const top = content.getBoundingClientRect().top;
		const scale =
			content.getBoundingClientRect().height / content.offsetHeight || 1;
		const drawn = Array.from(
			content.children,
			(line) =>
				(line.getBoundingClientRect().bottom - top) / scale +
				Number.parseFloat(paddingBottom),
		);
		if (drawn.length !== lines.length) return ["another number of lines"];
		const moved = drawn.findIndex(
			(bottom, index) => Math.abs(bottom - (measured[index] ?? bottom)) > 2,
		);
		if (moved === -1) return [];
		return [
			`${lines[moved]?.slice(0, 10)}: ${drawn[moved]}, not ${measured[moved]}, in ${getComputedStyle(element).width}`,
		];
	});
}

const ZOOMS = [1, 1.1, 1.25, 0.9];

// What zooming the browser does to the page: widths that are no whole numbers.
async function zoomTo(page: Page, zoom: number, width: number): Promise<void> {
	await page.evaluate(
		({ zoom, width }) => {
			document.documentElement.style.zoom = `${zoom}`;
			document.body.style.width = `${width}px`;
		},
		{ zoom, width },
	);
}

async function linesMovedAtAnyWidth(
	page: Page,
	field: Locator,
): Promise<Record<string, string[]>> {
	const moved: Record<string, string[]> = {};
	for (const zoom of ZOOMS) {
		for (let width = 500; width < 1300; width += 42) {
			await zoomTo(page, zoom, width / 1.1);
			const lines = await firstMovedLine(field);
			if (lines.length > 0) moved[`${width} at ${zoom}`] = lines;
		}
	}
	return moved;
}

for (const [name, size] of [
	["wide", { width: 1280, height: 900 }],
	["narrow", { width: 390, height: 844 }],
] as const) {
	test.describe(`on a ${name} screen`, () => {
		test.use({ viewport: size });

		test("draws the instructions where the textarea has them", async ({
			page,
			api,
		}) => {
			const { id } = await createProject(api, "Garden");
			const field = await openInstructions(page, id);
			await field.fill("# Title\n\ntext\n");
			await expect(layerOf(field).locator("span")).toHaveCount(1);
			await expectSameText(page, field);

			await field.fill(TEXT.repeat(3));
			for (const top of [0, 333, 100_000]) {
				await field.evaluate((element, top) => {
					element.scrollTop = top;
				}, top);
				await expectSameText(page, field);
			}
		});

		test("draws the system prompt where the textarea has it", async ({
			page,
		}) => {
			await page.goto("/");
			const dialog = await openComposerSettings(page);
			await animationsFinished(dialog);
			const field = dialog.getByLabel("System prompt");
			await field.fill(TEXT);
			await expect(layerOf(field)).toBeVisible();
			await field.hover();
			await page.mouse.wheel(0, 200);
			await expect
				.poll(() => field.evaluate((element) => element.scrollTop))
				.toBeGreaterThan(0);
			await expectSameText(page, field);

			await page.setViewportSize({ width: 700, height: 800 });
			await expectSameText(page, field);
		});
	});
}

test("wraps the instructions as the textarea does at any width", async ({
	page,
	api,
}) => {
	const { id } = await createProject(api, "Garden");
	const field = await openInstructions(page, id);
	await field.fill(WRAPPING.join("\n"));
	await expect(layerOf(field)).toBeVisible();
	expect(await linesMovedAtAnyWidth(page, field)).toEqual({});
});

test("wraps the system prompt as the textarea does at any width", async ({
	page,
}) => {
	await page.goto("/");
	const dialog = await openComposerSettings(page);
	await animationsFinished(dialog);
	const field = dialog.getByLabel("System prompt");
	await field.fill(WRAPPING.join("\n"));
	await expect(layerOf(field)).toBeVisible();
	const moved: Record<string, string[]> = {};
	for (const zoom of ZOOMS) {
		await zoomTo(page, zoom, 1000);
		for (let width = 360; width < 800; width += 42) {
			await page.setViewportSize({ width, height: 900 });
			const lines = await firstMovedLine(field);
			if (lines.length > 0) moved[`${width} at ${zoom}`] = lines;
		}
	}
	expect(moved).toEqual({});
});

test("draws the text where the textarea has it when zoomed", async ({
	page,
	api,
}) => {
	const { id } = await createProject(api, "Garden");
	const field = await openInstructions(page, id);
	await field.fill(WRAPPING.join("\n"));
	await expect(layerOf(field)).toBeVisible();
	for (const [zoom, width] of [
		[1.1, 930 / 1.1],
		[0.9, 700.3],
	] as const) {
		await zoomTo(page, zoom, width);
		for (const top of [700, 100_000]) {
			await field.evaluate((element, top) => {
				element.scrollTop = top;
			}, top);
			await expectSameText(page, field);
		}
	}
});

test("draws the text beside a scrollbar that takes up space", async ({
	playwright,
	browserName,
	baseURL,
	api,
}) => {
	const browser = await playwright[browserName].launch({
		ignoreDefaultArgs: ["--hide-scrollbars"],
	});
	const page = await browser.newPage({ baseURL });
	const { id } = await createProject(api, "Garden");
	const field = await openInstructions(page, id);
	await page.addStyleTag({
		content: "::-webkit-scrollbar { width: 15px; }",
	});
	await field.fill("# Title");
	await expect(layerOf(field)).toBeVisible();
	const { width = 0 } = (await field.boundingBox()) ?? {};
	const textWidth = () => field.evaluate((element) => element.clientWidth);
	expect(await textWidth()).toBe(width - 2);
	await expectSameText(page, field);
	await field.fill(TEXT.repeat(3));
	expect(await textWidth()).toBe(width - 17);
	await expectSameText(page, field);
	await field.fill(WRAPPING.join("\n"));
	expect(await linesMovedAtAnyWidth(page, field)).toEqual({});
	await browser.close();
});

test.describe("editing", () => {
	test.use({ permissions: ["clipboard-read", "clipboard-write"] });

	test("keeps the value and what is drawn right", async ({ page, api }) => {
		const { id } = await createProject(api, "Garden");
		const field = await openInstructions(page, id);
		const expectText = async (text: string) => {
			await expect(field).toHaveValue(text);
			expect(
				await layerOf(field).evaluate((element) =>
					Array.from(
						element.firstElementChild?.children ?? [],
						(line) => line.textContent,
					).join("\n"),
				),
			).toBe(text);
			await expectSameText(page, field);
		};
		await field.click();
		await page.keyboard.type("# Title");
		await expect(layerOf(field).locator("span")).toHaveText("# Title");
		await page.keyboard.press("Enter");
		await page.keyboard.type("- `a`");
		await expectText("# Title\n- `a`");

		await page.evaluate(
			(text) => navigator.clipboard.writeText(text),
			"```\r\n# code\r\n```\r\n",
		);
		await page.keyboard.press("ArrowUp");
		await page.keyboard.press("Home");
		await page.keyboard.press("ControlOrMeta+v");
		await expectText("```\n# code\n```\n# Title\n- `a`");

		await page.keyboard.press("ControlOrMeta+z");
		await expectText("# Title\n- `a`");
		await page.keyboard.press("ControlOrMeta+Shift+z");
		await expectText("```\n# code\n```\n# Title\n- `a`");

		await field.fill(TEXT.repeat(3));
		await field.press("ControlOrMeta+End");
		await page.keyboard.type("end");
		await expectText(`${TEXT.repeat(3)}end`);

		await page.getByRole("button", { name: "Save", exact: true }).click();
		await expect(page.getByText("Unsaved changes")).toHaveCount(0);
		await page.reload();
		await expectText(`${TEXT.repeat(3)}end`);
	});

	test("leaves the line being composed to the textarea", async ({
		page,
		api,
	}) => {
		const { id } = await createProject(api, "Garden");
		const field = await openInstructions(page, id);
		await field.fill(`${TEXT.repeat(2)}\n# 題名\n- end`);
		await field.press("ControlOrMeta+End");
		await page.keyboard.press("ArrowUp");
		await page.keyboard.press("End");
		const ownText = () =>
			field.evaluate((element) => {
				const { webkitTextFillColor, maskImage } = getComputedStyle(element);
				return {
					drawn: webkitTextFillColor !== "rgba(0, 0, 0, 0)",
					masked: maskImage !== "none",
				};
			});
		expect(await ownText()).toEqual({ drawn: false, masked: false });

		const cdp = await page.context().newCDPSession(page);
		for (const text of ["に", "日本語".repeat(40)]) {
			await cdp.send("Input.imeSetComposition", {
				text,
				selectionStart: text.length,
				selectionEnd: text.length,
			});
			await expect(field).toHaveValue(
				`${TEXT.repeat(2)}\n# 題名${text}\n- end`,
			);
			expect(await ownText()).toEqual({ drawn: true, masked: true });
			// With the underline, which only the textarea draws.
			await expectSameText(page, field);
		}

		await cdp.send("Input.insertText", { text: "日本" });
		await expect(field).toHaveValue(`${TEXT.repeat(2)}\n# 題名日本\n- end`);
		expect(await ownText()).toEqual({ drawn: false, masked: false });
		await expectSameText(page, field);
	});
});

test("is found once in the page and reads as one text box", async ({
	page,
	api,
}) => {
	const { id } = await createProject(api, "Garden");
	const field = await openInstructions(page, id);
	await field.fill("# Rosebush");
	await expect(layerOf(field).locator("span")).toHaveCount(1);
	await expect(composer(page)).toBeVisible();
	await expect(page.getByRole("tabpanel")).toMatchAriaSnapshot(
		[
			'- tabpanel "System Prompt":',
			"  - text: Instructions",
			'  - textbox "Instructions": "# Rosebush"',
			"  - paragraph",
			'  - button "Save"',
			"  - paragraph: Unsaved changes",
		].join("\n"),
	);
	// Selecting the page would take the layer's text along.
	await page.getByRole("heading", { level: 1 }).click();
	await page.keyboard.press("ControlOrMeta+a");
	expect(
		await page.evaluate(() => document.getSelection()?.toString()),
	).not.toContain("Rosebush");
	await page.evaluate(() => document.getSelection()?.removeAllRanges());
	// `window.find` searches as the browser's own search does.
	const finds = () => page.evaluate('window.find("Rosebush")');
	expect([await finds(), await finds()]).toEqual([true, false]);
});
