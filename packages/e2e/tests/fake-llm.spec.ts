import { TITLE_REQUEST } from "@caw/core/testing";
import { expect, test } from "@playwright/test";
import { FakeLlm } from "../src/fake-llm.ts";

function chat(llm: FakeLlm, text: string) {
	return fetch(`${llm.url}/chat/completions`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			model: "m",
			stream: true,
			messages: [{ role: "user", content: text }],
		}),
	});
}

function deltas(body: string): string {
	return body
		.split("\n\n")
		.filter((event) => event.startsWith("data: {"))
		.map((event) => JSON.parse(event.slice("data: ".length)))
		.map((data) => data.choices[0]?.delta?.content ?? "")
		.join("");
}

test.describe("FakeLlm", () => {
	let llm: FakeLlm;

	test.beforeEach(async () => {
		llm = await FakeLlm.start();
	});

	test.afterEach(async () => {
		await llm.close();
	});

	test("answers from the queues, then with the defaults", async () => {
		llm.reply("Queued");
		llm.title("Queued title");
		const queued = await chat(llm, "Hi");
		const title = await chat(llm, TITLE_REQUEST);
		const fallback = await chat(llm, "Again");
		expect(deltas(await queued.text())).toBe("Queued");
		expect(deltas(await title.text())).toBe("Queued title");
		const body = await fallback.text();
		expect(deltas(body)).toBe("Fake reply");
		expect(body.trimEnd().endsWith("data: [DONE]")).toBe(true);
		expect(llm.requests.map((r) => [r.kind, r.lastUserText])).toEqual([
			["reply", "Hi"],
			["title", TITLE_REQUEST],
			["reply", "Again"],
		]);
	});

	test("sends a held reply's chunks when told to", async () => {
		const stream = llm.replyStream();
		// Waits for the request, then writes.
		const early = stream.send("Early ");
		const response = await chat(llm, "Hi");
		await early;
		expect((await stream.request).lastUserText).toBe("Hi");
		await stream.send("late");
		await stream.finish();
		expect(deltas(await response.text())).toBe("Early late");
	});

	test("returns errors and the model list", async () => {
		llm.replyError(400, "Nope");
		const response = await chat(llm, "Hi");
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({ error: { message: "Nope" } });
		llm.models = ["a", "b"];
		const models = await (await fetch(`${llm.url}/models`)).json();
		expect(models.data.map((m: { id: string }) => m.id)).toEqual(["a", "b"]);
		llm.modelsError = { status: 503, message: "Listing is down" };
		const failed = await fetch(`${llm.url}/models`);
		expect(failed.status).toBe(503);
		expect(await failed.json()).toMatchObject({
			error: { message: "Listing is down" },
		});
	});
});
