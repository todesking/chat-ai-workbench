import { parseResponse } from "hono/client";
import { createConversation, sendMessage } from "../src/api.ts";
import { expect, test } from "../src/fixtures.ts";

// Checks the fixtures without a browser.
test.describe("server fixture", () => {
	test("serves the built web app for client routes", async ({ request }) => {
		const response = await request.get("/c/unknown-id");
		expect(response.status()).toBe(200);
		expect(response.headers()["content-type"]).toContain("text/html");
		expect(await response.text()).toContain('<div id="root">');
	});

	test("generates replies and titles with the fake LLM", async ({
		api,
		llm,
	}) => {
		llm.reply("Seeded reply");
		const conversation = await createConversation(api);
		const posted = await sendMessage(api, conversation.id, null, "Question");
		const assistantId = posted.generation?.messageId;

		await expect
			.poll(async () => {
				const current = await parseResponse(
					api.api.conversations[":id"].$get({
						param: { id: conversation.id },
					}),
				);
				const reply = current.messages.find((m) => m.id === assistantId);
				return [reply?.generation?.status, reply?.content, current.title];
			})
			.toEqual([
				"complete",
				[{ type: "text", text: "Seeded reply" }],
				"Fake title",
			]);
		expect(llm.requests.map((r) => r.kind)).toEqual(["reply", "title"]);
		expect(llm.requests[0]?.lastUserText).toBe("Question");
	});
});
