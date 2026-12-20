import { expect, test } from "../src/fixtures.ts";
import { composer, messageBox, userMessages } from "../src/ui.ts";

// A 2x2 PNG.
const PNG_BASE64 =
	"iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEUlEQVR4nGP4z8DA8B+MgBgAHfAD/dPQfSYAAAAASUVORK5CYII=";

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

// The parts of the last user message of a chat completions request.
function lastUserParts(body: Record<string, unknown>): unknown[] {
	const messages = Array.isArray(body.messages) ? body.messages : [];
	const last = messages.findLast(
		(message: unknown) => isRecord(message) && message.role === "user",
	);
	return isRecord(last) && Array.isArray(last.content) ? last.content : [];
}

test("sends an attached image to the model and shows its thumbnail", async ({
	page,
	llm,
}) => {
	llm.reply("A small picture.");
	await page.goto("/");
	await composer(page)
		.getByLabel("Files to attach")
		.setInputFiles({
			name: "dot.png",
			mimeType: "image/png",
			buffer: Buffer.from(PNG_BASE64, "base64"),
		});
	const pending = composer(page).getByRole("list", {
		name: "Attachments to send",
	});
	await expect(pending.getByText("dot.png")).toBeVisible();
	await expect(pending.locator("img")).toHaveJSProperty("naturalWidth", 2);
	await messageBox(page).fill("What is this?");
	await composer(page).getByRole("button", { name: "Send" }).click();
	await expect(page).toHaveURL(/\/c\/[^/]+$/);
	await expect(page.getByText("A small picture.")).toBeVisible();

	const [request] = llm.requestsOf("reply");
	if (request === undefined) throw new Error("no reply request");
	expect(request.lastUserText).toBe("What is this?");
	expect(lastUserParts(request.body)).toEqual([
		{
			type: "image_url",
			image_url: { url: `data:image/png;base64,${PNG_BASE64}` },
		},
		{ type: "text", text: "What is this?" },
	]);

	const thumbnail = userMessages(page)
		.first()
		.getByRole("img", { name: "dot.png" });
	await expect(thumbnail).toBeVisible();
	await expect(thumbnail).toHaveJSProperty("naturalWidth", 2);
	await expect(thumbnail.locator("xpath=..")).toHaveAttribute(
		"target",
		"_blank",
	);
});
