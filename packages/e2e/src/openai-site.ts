import type { JsonObject } from "@caw/shared";
import { parseResponse } from "hono/client";
import type { ApiClient } from "./api.ts";
import type { TestSite } from "./test-site.ts";

const PROVIDER_ID = "openai";
const PATH = "/v1/responses";

// The settings that ask the provider below for its replies.
export const OPENAI_SETTINGS = {
	provider: PROVIDER_ID,
	model: "gpt-test",
	compactThreshold: 5000,
} satisfies JsonObject;

// What the model writes, a compaction of the history among it.
type OutputItem = { text: string } | "compaction";

// Adds a provider of the type `openai`, which compacts the history, answered by
// `site`: the fake LLM speaks the chat completions only. The function returned
// sets the items that every call from then on is answered with.
export async function addOpenAi(
	api: ApiClient,
	site: TestSite,
): Promise<(...output: OutputItem[]) => void> {
	await parseResponse(
		api.api.providers[":id"].$put({
			param: { id: PROVIDER_ID },
			json: {
				type: "openai",
				baseURL: site.directUrl("/v1"),
				apiKey: { command: ["/bin/echo", "key"] },
			},
		}),
	);
	return (...output) =>
		site.page(PATH, responseStream(output), "text/event-stream");
}

function responseStream(output: readonly OutputItem[]): string {
	const events: JsonObject[] = [
		{
			type: "response.created",
			response: { id: "resp", created_at: 1700000000, model: "gpt-test" },
		},
	];
	output.forEach((item, output_index) => {
		const add = (type: string, data: JsonObject) =>
			events.push({ type, output_index, ...data });
		if (item === "compaction") {
			const compaction = {
				type: "compaction",
				id: `cmp_${output_index}`,
				encrypted_content: "encrypted",
			};
			add("response.output_item.added", { item: compaction });
			add("response.output_item.done", { item: compaction });
			return;
		}
		const id = `msg_${output_index}`;
		const message = { type: "message", id, role: "assistant" };
		add("response.output_item.added", {
			item: { ...message, status: "in_progress", content: [] },
		});
		add("response.output_text.delta", {
			item_id: id,
			content_index: 0,
			delta: item.text,
		});
		add("response.output_item.done", {
			item: {
				...message,
				status: "completed",
				content: [{ type: "output_text", text: item.text, annotations: [] }],
			},
		});
	});
	events.push({
		type: "response.completed",
		response: {
			id: "resp",
			created_at: 1700000000,
			model: "gpt-test",
			status: "completed",
			incomplete_details: null,
			usage: {
				input_tokens: 1200,
				input_tokens_details: { cached_tokens: 0 },
				output_tokens: 340,
				output_tokens_details: { reasoning_tokens: 0 },
				total_tokens: 1540,
			},
		},
	});
	return events
		.map((event, sequence_number) => {
			const data = JSON.stringify({ ...event, sequence_number });
			return `event: ${event.type}\ndata: ${data}\n\n`;
		})
		.join("");
}
