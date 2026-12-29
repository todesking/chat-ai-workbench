import type { Locator } from "@playwright/test";
import {
	createConversation,
	postedMessage,
	sendAside,
	sendMessage,
	waitForConversation,
} from "../src/api.ts";
import { expect, test } from "../src/fixtures.ts";
import { dragSelect } from "../src/selection.ts";
import {
	asideDraftText,
	askButton,
	askMessageBox,
	assistantMessages,
} from "../src/ui.ts";

const LONG_LINE = `const message = "${"a long line of words ".repeat(12)}${"x".repeat(200)}";`;
const CODE = `${LONG_LINE}\n\tconsole.log(message);`;

test.use({ permissions: ["clipboard-read", "clipboard-write"] });

function measure(pre: Locator) {
	return pre.evaluate((e) => ({
		overflow: e.scrollWidth - e.clientWidth,
		height: e.clientHeight,
	}));
}

test("wraps the long lines of a code block, keeping its text and mark", async ({
	page,
	api,
	llm,
}) => {
	const { id } = await createConversation(api);
	llm.reply(`\`\`\`ts\n${CODE}\n\`\`\``);
	const posted = await sendMessage(api, id, null, "Show me code");
	await waitForConversation(api, id);
	llm.reply("An answer.");
	await sendAside(
		api,
		id,
		postedMessage(posted, "assistant").id,
		"console.log",
		"What is it?",
	);
	await waitForConversation(api, id);
	await page.goto(`/c/${id}`);
	const message = assistantMessages(page).first();
	const pre = message.locator("pre");
	await expect(pre.locator("span[style]").first()).toBeVisible();
	// A code block in a mark is framed whole, with a button in its heading.
	const openMark = message.getByRole("button", { name: "Aside: console.log" });
	await expect(openMark).toBeVisible();
	const wrap = message.getByRole("button", { name: "Wrap lines" });

	const before = await measure(pre);
	expect(before.overflow).toBeGreaterThan(0);
	await pre.evaluate((e) => e.scrollTo({ left: 100 }));
	expect(await pre.evaluate((e) => e.scrollLeft)).toBe(100);

	await wrap.click();
	await expect(wrap).toHaveAttribute("aria-pressed", "true");
	const after = await measure(pre);
	expect(after.overflow).toBe(0);
	expect(after.height).toBeGreaterThan(before.height);
	await expect(openMark).toBeVisible();

	await message.getByRole("button", { name: "Copy code" }).click();
	await expect
		.poll(() => page.evaluate(() => navigator.clipboard.readText()))
		.toBe(CODE);

	// A selection over a line that is wrapped quotes it as one line.
	await dragSelect(page, pre, "const message", "console");
	await askButton(page).click();
	await expect(askMessageBox(page)).toHaveValue(
		asideDraftText(`${LONG_LINE}\n\tconsole`),
	);
	await page.keyboard.press("Escape");

	await wrap.click();
	await expect(wrap).toHaveAttribute("aria-pressed", "false");
	expect(await measure(pre)).toEqual(before);
});
