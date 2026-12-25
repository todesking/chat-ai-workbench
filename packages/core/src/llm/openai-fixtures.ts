import type { JsonObject } from "@caw/shared";
import type { SseEvent } from "./test-helpers.ts";

export const openaiResponsesStream: SseEvent[] = [
	{
		event: "response.created",
		data: {
			type: "response.created",
			sequence_number: 0,
			response: { id: "resp_1", created_at: 1700000000, model: "gpt-test" },
		},
	},
	{
		event: "response.output_item.added",
		data: {
			type: "response.output_item.added",
			sequence_number: 1,
			output_index: 0,
			item: { type: "reasoning", id: "rs_1", summary: [] },
		},
	},
	{
		event: "response.reasoning_summary_part.added",
		data: {
			type: "response.reasoning_summary_part.added",
			sequence_number: 2,
			item_id: "rs_1",
			output_index: 0,
			summary_index: 0,
			part: { type: "summary_text", text: "" },
		},
	},
	{
		event: "response.reasoning_summary_text.delta",
		data: {
			type: "response.reasoning_summary_text.delta",
			sequence_number: 3,
			item_id: "rs_1",
			output_index: 0,
			summary_index: 0,
			delta: "Thinking about it",
		},
	},
	{
		event: "response.reasoning_summary_part.done",
		data: {
			type: "response.reasoning_summary_part.done",
			sequence_number: 4,
			item_id: "rs_1",
			output_index: 0,
			summary_index: 0,
			part: { type: "summary_text", text: "Thinking about it" },
		},
	},
	{
		event: "response.output_item.done",
		data: {
			type: "response.output_item.done",
			sequence_number: 5,
			output_index: 0,
			item: {
				type: "reasoning",
				id: "rs_1",
				encrypted_content: null,
				summary: [{ type: "summary_text", text: "Thinking about it" }],
			},
		},
	},
	{
		event: "response.output_item.added",
		data: {
			type: "response.output_item.added",
			sequence_number: 6,
			output_index: 1,
			item: {
				type: "message",
				id: "msg_1",
				status: "in_progress",
				role: "assistant",
				content: [],
			},
		},
	},
	{
		event: "response.output_text.delta",
		data: {
			type: "response.output_text.delta",
			sequence_number: 7,
			item_id: "msg_1",
			output_index: 1,
			content_index: 0,
			delta: "Hi",
		},
	},
	{
		event: "response.output_text.delta",
		data: {
			type: "response.output_text.delta",
			sequence_number: 8,
			item_id: "msg_1",
			output_index: 1,
			content_index: 0,
			delta: " there",
		},
	},
	{
		event: "response.output_item.done",
		data: {
			type: "response.output_item.done",
			sequence_number: 9,
			output_index: 1,
			item: {
				type: "message",
				id: "msg_1",
				status: "completed",
				role: "assistant",
				content: [{ type: "output_text", text: "Hi there", annotations: [] }],
			},
		},
	},
	{
		event: "response.completed",
		data: {
			type: "response.completed",
			sequence_number: 10,
			response: {
				id: "resp_1",
				created_at: 1700000000,
				model: "gpt-test",
				status: "completed",
				incomplete_details: null,
				usage: {
					input_tokens: 30,
					input_tokens_details: { cached_tokens: 5 },
					output_tokens: 40,
					output_tokens_details: { reasoning_tokens: 25 },
					total_tokens: 70,
				},
			},
		},
	},
];

export const openaiCompatibleStream: SseEvent[] = [
	{
		data: {
			id: "chatcmpl-1",
			object: "chat.completion.chunk",
			created: 1700000000,
			model: "local-model",
			choices: [
				{
					index: 0,
					delta: { role: "assistant", content: "" },
					finish_reason: null,
				},
			],
		},
	},
	{
		data: {
			id: "chatcmpl-1",
			object: "chat.completion.chunk",
			created: 1700000000,
			model: "local-model",
			choices: [{ index: 0, delta: { content: "Hey" }, finish_reason: null }],
		},
	},
	{
		data: {
			id: "chatcmpl-1",
			object: "chat.completion.chunk",
			created: 1700000000,
			model: "local-model",
			choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
		},
	},
	{
		data: {
			id: "chatcmpl-1",
			object: "chat.completion.chunk",
			created: 1700000000,
			model: "local-model",
			choices: [],
			usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 },
		},
	},
	{ data: "[DONE]" },
];

function openaiFunctionCallEvents(
	sequenceStart: number,
	outputIndex: number,
	call: { id: string; callId: string; name: string; arguments: string },
): SseEvent[] {
	const item = {
		type: "function_call",
		id: call.id,
		call_id: call.callId,
		name: call.name,
	};
	return [
		{
			event: "response.output_item.added",
			data: {
				type: "response.output_item.added",
				sequence_number: sequenceStart,
				output_index: outputIndex,
				item: { ...item, arguments: "", status: "in_progress" },
			},
		},
		{
			event: "response.function_call_arguments.delta",
			data: {
				type: "response.function_call_arguments.delta",
				sequence_number: sequenceStart + 1,
				item_id: call.id,
				output_index: outputIndex,
				delta: call.arguments,
			},
		},
		{
			event: "response.function_call_arguments.done",
			data: {
				type: "response.function_call_arguments.done",
				sequence_number: sequenceStart + 2,
				item_id: call.id,
				output_index: outputIndex,
				arguments: call.arguments,
			},
		},
		{
			event: "response.output_item.done",
			data: {
				type: "response.output_item.done",
				sequence_number: sequenceStart + 3,
				output_index: outputIndex,
				item: { ...item, arguments: call.arguments, status: "completed" },
			},
		},
	];
}

// Text followed by two function calls, the second with unparsable arguments.
export const openaiToolCallStream: SseEvent[] = [
	{
		event: "response.created",
		data: {
			type: "response.created",
			sequence_number: 0,
			response: { id: "resp_2", created_at: 1700000000, model: "gpt-test" },
		},
	},
	{
		event: "response.output_item.added",
		data: {
			type: "response.output_item.added",
			sequence_number: 1,
			output_index: 0,
			item: {
				type: "message",
				id: "msg_2",
				status: "in_progress",
				role: "assistant",
				content: [],
			},
		},
	},
	{
		event: "response.output_text.delta",
		data: {
			type: "response.output_text.delta",
			sequence_number: 2,
			item_id: "msg_2",
			output_index: 0,
			content_index: 0,
			delta: "Fetching.",
		},
	},
	{
		event: "response.output_item.done",
		data: {
			type: "response.output_item.done",
			sequence_number: 3,
			output_index: 0,
			item: {
				type: "message",
				id: "msg_2",
				status: "completed",
				role: "assistant",
				content: [{ type: "output_text", text: "Fetching.", annotations: [] }],
			},
		},
	},
	...openaiFunctionCallEvents(4, 1, {
		id: "fc_1",
		callId: "call_1",
		name: "web_fetch",
		arguments: '{"url":"https://example.com"}',
	}),
	...openaiFunctionCallEvents(8, 2, {
		id: "fc_2",
		callId: "call_2",
		name: "web_fetch",
		arguments: '{"url":',
	}),
	{
		event: "response.completed",
		data: {
			type: "response.completed",
			sequence_number: 12,
			response: {
				id: "resp_2",
				created_at: 1700000000,
				model: "gpt-test",
				status: "completed",
				incomplete_details: null,
				usage: {
					input_tokens: 60,
					input_tokens_details: { cached_tokens: 0 },
					output_tokens: 20,
					output_tokens_details: { reasoning_tokens: 0 },
					total_tokens: 80,
				},
			},
		},
	},
];

// A reasoning item with encrypted content followed by a function call, as
// returned with `include: ["reasoning.encrypted_content"]`.
export const openaiReasoningToolCallStream: SseEvent[] = [
	{
		event: "response.created",
		data: {
			type: "response.created",
			sequence_number: 0,
			response: { id: "resp_3", created_at: 1700000000, model: "gpt-test" },
		},
	},
	{
		event: "response.output_item.added",
		data: {
			type: "response.output_item.added",
			sequence_number: 1,
			output_index: 0,
			item: {
				type: "reasoning",
				id: "rs_3",
				summary: [],
				encrypted_content: "enc-partial",
			},
		},
	},
	{
		event: "response.reasoning_summary_part.added",
		data: {
			type: "response.reasoning_summary_part.added",
			sequence_number: 2,
			item_id: "rs_3",
			output_index: 0,
			summary_index: 0,
			part: { type: "summary_text", text: "" },
		},
	},
	{
		event: "response.reasoning_summary_text.delta",
		data: {
			type: "response.reasoning_summary_text.delta",
			sequence_number: 3,
			item_id: "rs_3",
			output_index: 0,
			summary_index: 0,
			delta: "Need the page",
		},
	},
	{
		event: "response.reasoning_summary_part.done",
		data: {
			type: "response.reasoning_summary_part.done",
			sequence_number: 4,
			item_id: "rs_3",
			output_index: 0,
			summary_index: 0,
			part: { type: "summary_text", text: "Need the page" },
		},
	},
	{
		event: "response.output_item.done",
		data: {
			type: "response.output_item.done",
			sequence_number: 5,
			output_index: 0,
			item: {
				type: "reasoning",
				id: "rs_3",
				encrypted_content: "enc-reasoning-3",
				summary: [{ type: "summary_text", text: "Need the page" }],
			},
		},
	},
	...openaiFunctionCallEvents(6, 1, {
		id: "fc_3",
		callId: "call_3",
		name: "web_fetch",
		arguments: '{"url":"https://example.com"}',
	}),
	{
		event: "response.completed",
		data: {
			type: "response.completed",
			sequence_number: 10,
			response: {
				id: "resp_3",
				created_at: 1700000000,
				model: "gpt-test",
				status: "completed",
				incomplete_details: null,
				usage: {
					input_tokens: 20,
					input_tokens_details: { cached_tokens: 0 },
					output_tokens: 30,
					output_tokens_details: { reasoning_tokens: 10 },
					total_tokens: 50,
				},
			},
		},
	},
];

// An item of the web search OpenAI runs: a search or an opened page.
function openaiWebSearchCallEvents(
	sequenceStart: number,
	outputIndex: number,
	id: string,
	action: JsonObject,
	status = "completed",
): SseEvent[] {
	const progress = (type: string, offset: number): SseEvent => ({
		event: type,
		data: {
			type,
			sequence_number: sequenceStart + offset,
			output_index: outputIndex,
			item_id: id,
		},
	});
	return [
		{
			event: "response.output_item.added",
			data: {
				type: "response.output_item.added",
				sequence_number: sequenceStart,
				output_index: outputIndex,
				item: { type: "web_search_call", id, status: "in_progress" },
			},
		},
		progress("response.web_search_call.in_progress", 1),
		progress("response.web_search_call.searching", 2),
		progress("response.web_search_call.completed", 3),
		{
			event: "response.output_item.done",
			data: {
				type: "response.output_item.done",
				sequence_number: sequenceStart + 4,
				output_index: outputIndex,
				item: { type: "web_search_call", id, status, action },
			},
		},
	];
}

function openaiCreatedEvent(id: string): SseEvent {
	return {
		event: "response.created",
		data: {
			type: "response.created",
			sequence_number: 0,
			response: { id, created_at: 1700000000, model: "gpt-test" },
		},
	};
}

function openaiCompletedEvent(sequence: number, id: string): SseEvent {
	return {
		event: "response.completed",
		data: {
			type: "response.completed",
			sequence_number: sequence,
			response: {
				id,
				created_at: 1700000000,
				model: "gpt-test",
				status: "completed",
				incomplete_details: null,
				usage: {
					input_tokens: 9000,
					input_tokens_details: { cached_tokens: 0 },
					output_tokens: 120,
					output_tokens_details: { reasoning_tokens: 0 },
					total_tokens: 9120,
				},
			},
		},
	};
}

// The action of the search in the streams below, as OpenAI gives and takes it.
export const openaiSearchAction = {
	type: "search",
	queries: ["node.js latest lts"],
	sources: [
		{ type: "url", url: "https://nodejs.org/en/download" },
		{ type: "url", url: "https://example.com/node" },
	],
};

export const openaiWebSearchText =
	"Node.js 24 is the latest LTS. ([nodejs.org](https://nodejs.org/en/download))";

// A search and an opened page, then the reply citing the page.
export const openaiWebSearchStream: SseEvent[] = [
	openaiCreatedEvent("resp_4"),
	...openaiWebSearchCallEvents(1, 0, "ws_1", openaiSearchAction),
	...openaiWebSearchCallEvents(6, 1, "ws_2", {
		type: "open_page",
		url: "https://nodejs.org/en/download",
	}),
	{
		event: "response.output_item.added",
		data: {
			type: "response.output_item.added",
			sequence_number: 11,
			output_index: 2,
			item: {
				type: "message",
				id: "msg_4",
				status: "in_progress",
				role: "assistant",
				content: [],
			},
		},
	},
	{
		event: "response.output_text.delta",
		data: {
			type: "response.output_text.delta",
			sequence_number: 12,
			item_id: "msg_4",
			output_index: 2,
			content_index: 0,
			delta: openaiWebSearchText,
		},
	},
	{
		event: "response.output_text.annotation.added",
		data: {
			type: "response.output_text.annotation.added",
			sequence_number: 13,
			item_id: "msg_4",
			output_index: 2,
			content_index: 0,
			annotation_index: 0,
			annotation: openaiCitation(),
		},
	},
	{
		event: "response.output_item.done",
		data: {
			type: "response.output_item.done",
			sequence_number: 14,
			output_index: 2,
			item: {
				type: "message",
				id: "msg_4",
				status: "completed",
				role: "assistant",
				content: [
					{
						type: "output_text",
						text: openaiWebSearchText,
						annotations: [openaiCitation()],
					},
				],
			},
		},
	},
	openaiCompletedEvent(15, "resp_4"),
];

function openaiCitation() {
	return {
		type: "url_citation",
		url: "https://nodejs.org/en/download",
		title: "Download Node.js",
		start_index: 30,
		end_index: openaiWebSearchText.length,
	};
}

// A search that failed, and nothing else.
export const openaiFailedWebSearchStream: SseEvent[] = [
	openaiCreatedEvent("resp_5"),
	...openaiWebSearchCallEvents(
		1,
		0,
		"ws_3",
		{ type: "search", queries: ["node.js"] },
		"failed",
	),
	openaiCompletedEvent(6, "resp_5"),
];

// A search, then a call of the function `name`.
export function openaiWebSearchToolCallStream(
	name: string,
	input: JsonObject,
): SseEvent[] {
	return [
		openaiCreatedEvent("resp_6"),
		...openaiWebSearchCallEvents(1, 0, "ws_1", openaiSearchAction),
		...openaiFunctionCallEvents(6, 1, {
			id: "fc_1",
			callId: "call_1",
			name,
			arguments: JSON.stringify(input),
		}),
		openaiCompletedEvent(10, "resp_6"),
	];
}

// A compaction, whose encrypted content is complete only when it is done.
function openaiCompactionEvents(
	sequenceStart: number,
	outputIndex: number,
	item: JsonObject,
): SseEvent[] {
	return [
		{
			event: "response.output_item.added",
			data: {
				type: "response.output_item.added",
				sequence_number: sequenceStart,
				output_index: outputIndex,
				item: { type: "compaction", ...item, encrypted_content: "enc-part" },
			},
		},
		{
			event: "response.output_item.done",
			data: {
				type: "response.output_item.done",
				sequence_number: sequenceStart + 1,
				output_index: outputIndex,
				item: { type: "compaction", ...item },
			},
		},
	];
}

function openaiTextEvents(
	sequenceStart: number,
	outputIndex: number,
	id: string,
	text: string,
): SseEvent[] {
	const item = { type: "message", id, role: "assistant" };
	return [
		{
			event: "response.output_item.added",
			data: {
				type: "response.output_item.added",
				sequence_number: sequenceStart,
				output_index: outputIndex,
				item: { ...item, status: "in_progress", content: [] },
			},
		},
		{
			event: "response.output_text.delta",
			data: {
				type: "response.output_text.delta",
				sequence_number: sequenceStart + 1,
				item_id: id,
				output_index: outputIndex,
				content_index: 0,
				delta: text,
			},
		},
		{
			event: "response.output_item.done",
			data: {
				type: "response.output_item.done",
				sequence_number: sequenceStart + 2,
				output_index: outputIndex,
				item: {
					...item,
					status: "completed",
					content: [{ type: "output_text", text, annotations: [] }],
				},
			},
		},
	];
}

export type OpenAIOutput =
	| { compaction: JsonObject }
	| { text: string }
	| { call: { callId: string; name: string; input: JsonObject } }
	// A web search with `openaiSearchAction`.
	| { search: string };

// The compaction item `name` as OpenAI gives and takes it.
export function openaiCompactionItem(name: string) {
	return { type: "compaction", id: name, encrypted_content: `enc-${name}` };
}

// A response with these output items, in this order.
export function openaiOutputStream(...output: OpenAIOutput[]): SseEvent[] {
	const events = [openaiCreatedEvent("resp_7")];
	output.forEach((item, index) => {
		const sequence = events.length;
		if ("compaction" in item) {
			events.push(...openaiCompactionEvents(sequence, index, item.compaction));
		} else if ("text" in item) {
			events.push(
				...openaiTextEvents(sequence, index, `msg_${index}`, item.text),
			);
		} else if ("search" in item) {
			events.push(
				...openaiWebSearchCallEvents(
					sequence,
					index,
					item.search,
					openaiSearchAction,
				),
			);
		} else {
			const { callId, name, input } = item.call;
			events.push(
				...openaiFunctionCallEvents(sequence, index, {
					id: `fc_${callId}`,
					callId,
					name,
					arguments: JSON.stringify(input),
				}),
			);
		}
	});
	return [...events, openaiCompletedEvent(events.length, "resp_7")];
}
