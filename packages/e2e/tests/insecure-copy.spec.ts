import type { Locator, Page } from "@playwright/test";
import {
	createConversation,
	sendMessage,
	waitForConversation,
} from "../src/api.ts";
import { expect, test } from "../src/fixtures.ts";
import {
	animationsFinished,
	assistantMessages,
	mainThread,
	messageBox,
	openGenerationDetails,
	userMessages,
} from "../src/ui.ts";

// Browsers leave `navigator.clipboard` out of a page opened over http at
// another host than localhost.
test.beforeEach(async ({ page }) => {
	await page.addInitScript(() => {
		Object.defineProperty(Navigator.prototype, "clipboard", {
			get: () => undefined,
		});
	});
});

const QUESTION = "First line\n\n  indented  line\nLast line";
const CODE = "function f() {\n\treturn 1;\n}\n\nf();";
// Long enough for the thread to scroll.
const REPLY = `# Plan\n\n- **Bold** item\n\n\`\`\`js\n${CODE}\n\`\`\`\n\n${Array.from(
	{ length: 40 },
	(_, i) => `Paragraph ${i + 1}`,
).join("\n\n")}`;

// Presses a copy button and checks that only the clipboard has changed.
async function copyWith(button: Locator, copied: Locator): Promise<void> {
	// Scrolls to the button before its position is taken.
	await button.hover();
	const handle = await button.elementHandle();
	if (handle === null) throw new Error("No button");
	const position = await handle.boundingBox();
	await button.click();
	await expect(copied).toBeVisible();
	expect(await handle.evaluate((e) => e === document.activeElement)).toBe(true);
	expect(await handle.boundingBox()).toEqual(position);
}

async function pasteInto(page: Page): Promise<string> {
	const box = messageBox(page);
	await box.fill("");
	await box.press("ControlOrMeta+v");
	await expect(box).not.toHaveValue("");
	return box.inputValue();
}

test("copies without navigator.clipboard", async ({ page, api, llm }) => {
	const { id } = await createConversation(api, { title: "Copying" });
	llm.reply(REPLY);
	await sendMessage(api, id, null, QUESTION);
	await waitForConversation(api, id);
	await page.goto(`/c/${id}`);
	const reply = assistantMessages(page).first();
	await expect(reply).toHaveAttribute("aria-busy", "false");
	expect(await page.evaluate(() => navigator.clipboard === undefined)).toBe(
		true,
	);
	// Toasts of earlier copies may still be shown.
	const toast = page.getByText("Copied to the clipboard").first();
	const copy = { name: "Copy", exact: true };

	await test.step("messages", async () => {
		// The conversation opens at its reply.
		await expect
			.poll(() => mainThread(page).evaluate((e) => e.scrollTop))
			.toBeGreaterThan(0);
		await copyWith(reply.getByRole("button", copy), toast);
		expect(await pasteInto(page)).toBe(REPLY);
		await copyWith(userMessages(page).first().getByRole("button", copy), toast);
		expect(await pasteInto(page)).toBe(QUESTION);
	});

	await test.step("a code block", async () => {
		await copyWith(
			reply.getByRole("button", { name: "Copy code" }),
			reply.getByRole("button", { name: "Copied" }),
		);
		expect((await pasteInto(page)).trimEnd()).toBe(CODE);
	});

	await test.step("the JSON in the sheet of the details", async () => {
		const details = await openGenerationDetails(page, reply);
		await animationsFinished(details);
		await copyWith(
			details.getByRole("button", { name: "Copy Snapshot JSON" }),
			toast,
		);
		await page.keyboard.press("Escape");
		await expect(details).toBeHidden();
		const pasted = await pasteInto(page);
		expect(pasted).toContain("\n");
		expect(JSON.parse(pasted)).toMatchObject({
			status: "complete",
			purpose: "reply",
		});
	});
});
