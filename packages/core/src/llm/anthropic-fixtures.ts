import type { SseEvent } from "./test-helpers.ts";

export const anthropicThinkingStream: SseEvent[] = [
	{
		event: "message_start",
		data: {
			type: "message_start",
			message: {
				id: "msg_01",
				type: "message",
				role: "assistant",
				model: "claude-test",
				content: [],
				stop_reason: null,
				stop_sequence: null,
				usage: { input_tokens: 12, output_tokens: 1 },
			},
		},
	},
	{
		event: "content_block_start",
		data: {
			type: "content_block_start",
			index: 0,
			content_block: { type: "thinking", thinking: "", signature: "" },
		},
	},
	{
		event: "content_block_delta",
		data: {
			type: "content_block_delta",
			index: 0,
			delta: { type: "thinking_delta", thinking: "Let me " },
		},
	},
	{
		event: "content_block_delta",
		data: {
			type: "content_block_delta",
			index: 0,
			delta: { type: "thinking_delta", thinking: "think." },
		},
	},
	{
		event: "content_block_delta",
		data: {
			type: "content_block_delta",
			index: 0,
			delta: { type: "signature_delta", signature: "sig-abc" },
		},
	},
	{
		event: "content_block_stop",
		data: { type: "content_block_stop", index: 0 },
	},
	{
		event: "content_block_start",
		data: {
			type: "content_block_start",
			index: 1,
			content_block: { type: "text", text: "" },
		},
	},
	{
		event: "content_block_delta",
		data: {
			type: "content_block_delta",
			index: 1,
			delta: { type: "text_delta", text: "Hello" },
		},
	},
	{
		event: "content_block_delta",
		data: {
			type: "content_block_delta",
			index: 1,
			delta: { type: "text_delta", text: " world" },
		},
	},
	{
		event: "content_block_stop",
		data: { type: "content_block_stop", index: 1 },
	},
	{
		event: "message_delta",
		data: {
			type: "message_delta",
			delta: { stop_reason: "end_turn", stop_sequence: null },
			usage: { output_tokens: 20 },
		},
	},
	{ event: "message_stop", data: { type: "message_stop" } },
];

export const anthropicTextStream: SseEvent[] = [
	anthropicThinkingStream[0],
	...anthropicThinkingStream.slice(6),
].filter((event): event is SseEvent => event !== undefined);

// Text followed by a tool call whose input arrives in two deltas.
export const anthropicToolCallStream: SseEvent[] = [
	{
		event: "message_start",
		data: {
			type: "message_start",
			message: {
				id: "msg_02",
				type: "message",
				role: "assistant",
				model: "claude-test",
				content: [],
				stop_reason: null,
				stop_sequence: null,
				usage: { input_tokens: 50, output_tokens: 1 },
			},
		},
	},
	{
		event: "content_block_start",
		data: {
			type: "content_block_start",
			index: 0,
			content_block: { type: "text", text: "" },
		},
	},
	{
		event: "content_block_delta",
		data: {
			type: "content_block_delta",
			index: 0,
			delta: { type: "text_delta", text: "Fetching." },
		},
	},
	{
		event: "content_block_stop",
		data: { type: "content_block_stop", index: 0 },
	},
	{
		event: "content_block_start",
		data: {
			type: "content_block_start",
			index: 1,
			content_block: {
				type: "tool_use",
				id: "toolu_01",
				name: "web_fetch",
				input: {},
			},
		},
	},
	{
		event: "content_block_delta",
		data: {
			type: "content_block_delta",
			index: 1,
			delta: { type: "input_json_delta", partial_json: '{"url":' },
		},
	},
	{
		event: "content_block_delta",
		data: {
			type: "content_block_delta",
			index: 1,
			delta: {
				type: "input_json_delta",
				partial_json: '"https://example.com"}',
			},
		},
	},
	{
		event: "content_block_stop",
		data: { type: "content_block_stop", index: 1 },
	},
	{
		event: "message_delta",
		data: {
			type: "message_delta",
			delta: { stop_reason: "tool_use", stop_sequence: null },
			usage: { output_tokens: 30 },
		},
	},
	{ event: "message_stop", data: { type: "message_stop" } },
];

// The web search Anthropic runs, turned on with `extraBody`.
export const anthropicWebSearchStream: SseEvent[] = [
	...anthropicTextStream.slice(0, 1),
	{
		event: "content_block_start",
		data: {
			type: "content_block_start",
			index: 0,
			content_block: {
				type: "server_tool_use",
				id: "srvtoolu_1",
				name: "web_search",
				input: {},
			},
		},
	},
	{
		event: "content_block_delta",
		data: {
			type: "content_block_delta",
			index: 0,
			delta: { type: "input_json_delta", partial_json: '{"query":"node.js"}' },
		},
	},
	{
		event: "content_block_stop",
		data: { type: "content_block_stop", index: 0 },
	},
	{
		event: "content_block_start",
		data: {
			type: "content_block_start",
			index: 1,
			content_block: {
				type: "web_search_tool_result",
				tool_use_id: "srvtoolu_1",
				content: [
					{
						type: "web_search_result",
						url: "https://nodejs.org/en/download",
						title: "Download Node.js",
						encrypted_content: "enc",
						page_age: null,
					},
				],
			},
		},
	},
	{
		event: "content_block_stop",
		data: { type: "content_block_stop", index: 1 },
	},
	...anthropicTextStream.slice(1),
];
