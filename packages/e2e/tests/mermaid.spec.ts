import { expect, test } from "../src/fixtures.ts";
import { assistantMessages, send } from "../src/ui.ts";

test("draws a Mermaid block once it is closed and switches to its source", async ({
	page,
	llm,
}) => {
	const reply = llm.replyStream();
	await page.goto("/");
	await send(page, "Draw it");
	await reply.request;

	const message = assistantMessages(page).last();
	await reply.send(
		"Here it is:\n\n```mermaid\nflowchart LR\n  A[Start] --> B[Finish]\n",
	);
	await expect(
		message.getByText("Diagram (waiting for the end of the block)…"),
	).toBeVisible();
	const diagram = message.locator("[data-mermaid-diagram] svg");
	await expect(diagram).toHaveCount(0);

	await reply.send("```\n\nThat is all.");
	await expect(message.getByText("That is all.")).toBeVisible();
	await expect(diagram).toBeVisible();
	await expect(diagram).toContainText("Start");
	await expect(diagram).toContainText("Finish");
	await reply.finish();
	await expect(page.getByRole("button", { name: "Stop" })).toBeHidden();
	await expect(diagram).toBeVisible();

	await message.getByRole("button", { name: "Source" }).click();
	await expect(diagram).toHaveCount(0);
	await expect(message.locator("pre code")).toContainText(
		"A[Start] --> B[Finish]",
	);
	await message.getByRole("button", { name: "Diagram" }).click();
	await expect(diagram).toBeVisible();
});
