import type {
	ContextTool,
	GenerationParams,
	GenerationSettings,
	JsonObject,
} from "@caw/shared";
import type { LanguageModelCallOptions } from "ai";
import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { streamLlm } from "./adapter.ts";
import {
	anthropicTextStream,
	anthropicThinkingStream,
	anthropicToolCallStream,
	anthropicWebSearchStream,
} from "./anthropic-fixtures.ts";
import {
	openaiCompactionItem,
	openaiCompatibleStream,
	openaiFailedWebSearchStream,
	openaiOutputStream,
	openaiReasoningToolCallStream,
	openaiResponsesStream,
	openaiToolCallStream,
	openaiWebSearchStream,
	openaiWebSearchText,
} from "./openai-fixtures.ts";
import {
	type MockResponse,
	mockFetch,
	type SseEvent,
	sseChunks,
} from "./test-helpers.ts";
import type {
	LlmAdapterOptions,
	LlmEvent,
	LlmMessage,
	LlmRequest,
	LlmStream,
	ResolvedProvider,
} from "./types.ts";

const anthropic: ResolvedProvider = { type: "anthropic", apiKey: "sk-ant" };
const openai: ResolvedProvider = { type: "openai", apiKey: "sk-openai" };
const chatgpt: ResolvedProvider = {
	type: "chatgpt",
	baseURL: "https://api.openai.com/v1",
	apiKey: "chatgpt-access-token",
};

const userHi: LlmMessage[] = [
	{ role: "user", content: [{ type: "text", text: "Hi" }] },
];

const rateLimitBody = JSON.stringify({
	type: "error",
	error: { type: "rate_limit_error", message: "Rate limited" },
});

async function collect(
	stream: LlmStream,
	onEvent?: (event: LlmEvent) => void | Promise<void>,
): Promise<LlmEvent[]> {
	const events: LlmEvent[] = [];
	for await (const event of stream) {
		events.push(event);
		await onEvent?.(event);
	}
	return events;
}

type StartOptions = LlmAdapterOptions &
	Pick<LlmRequest, "tools" | "toolChoice" | "loadBlob"> & {
		signal?: AbortSignal;
		messages?: LlmMessage[];
	};

function start(
	provider: ResolvedProvider,
	settings: Partial<GenerationSettings>,
	responses: MockResponse[],
	{
		signal,
		messages = userHi,
		tools,
		toolChoice,
		loadBlob,
		...options
	}: StartOptions = {},
) {
	const mock = mockFetch(responses);
	let clock = 1_000_000;
	const stream = streamLlm(
		{
			provider,
			settings: {
				provider: "p",
				model: "m",
				...settings,
				params: { maxOutputTokens: 1024, ...settings.params },
			},
			messages,
			...(signal === undefined ? {} : { signal }),
			...(tools === undefined ? {} : { tools }),
			...(toolChoice === undefined ? {} : { toolChoice }),
			...(loadBlob === undefined ? {} : { loadBlob }),
		},
		{
			fetch: mock.fetch,
			now: () => clock++,
			random: () => 0.5,
			...options,
		},
	);
	return { stream, calls: mock.calls };
}

function bodyOf(calls: { body: string | undefined }[], index = 0): unknown {
	const body = calls[index]?.body;
	return body === undefined ? undefined : JSON.parse(body);
}

afterEach(() => {
	vi.useRealTimers();
});

describe("streamLlm normalization", () => {
	it("normalizes Anthropic thinking and text into part events", async () => {
		const { stream, calls } = start(anthropic, { model: "claude-test" }, [
			{ kind: "stream", chunks: sseChunks(anthropicThinkingStream) },
		]);
		const events = await collect(stream);
		expect(events).toEqual([
			{ type: "part-start", index: 0, partType: "reasoning" },
			{ type: "delta", index: 0, text: "Let me " },
			{ type: "delta", index: 0, text: "think." },
			{
				type: "part-end",
				index: 0,
				providerMetadata: { anthropic: { signature: "sig-abc" } },
			},
			{ type: "part-start", index: 1, partType: "text" },
			{ type: "delta", index: 1, text: "Hello" },
			{ type: "delta", index: 1, text: " world" },
			{ type: "part-end", index: 1 },
			{
				type: "usage",
				usage: expect.objectContaining({
					inputTokens: 12,
					outputTokens: 20,
					totalTokens: 32,
				}),
				providerUsage: expect.objectContaining({ input_tokens: 12 }),
			},
			expect.objectContaining({ type: "finish", finishReason: "stop" }),
		]);
		expect(calls[0]?.url).toBe("https://api.anthropic.com/v1/messages");
		expect(calls[0]?.headers["x-api-key"]).toBe("sk-ant");
	});

	it("normalizes an OpenAI Responses stream with reasoning summaries", async () => {
		const { stream, calls } = start(openai, { model: "gpt-test" }, [
			{ kind: "stream", chunks: sseChunks(openaiResponsesStream) },
		]);
		const events = await collect(stream);
		expect(events).toEqual([
			{ type: "part-start", index: 0, partType: "reasoning" },
			{ type: "delta", index: 0, text: "Thinking about it" },
			{
				type: "part-end",
				index: 0,
				providerMetadata: {
					openai: { itemId: "rs_1", reasoningEncryptedContent: null },
				},
			},
			{ type: "part-start", index: 1, partType: "text" },
			{ type: "delta", index: 1, text: "Hi" },
			{ type: "delta", index: 1, text: " there" },
			{
				type: "part-end",
				index: 1,
				providerMetadata: { openai: { itemId: "msg_1" } },
			},
			{
				type: "usage",
				usage: {
					inputTokens: 30,
					outputTokens: 40,
					totalTokens: 70,
					reasoningTokens: 25,
					cachedInputTokens: 5,
				},
				providerUsage: {
					input_tokens: 30,
					input_tokens_details: { cached_tokens: 5 },
					output_tokens: 40,
					output_tokens_details: { reasoning_tokens: 25 },
					total_tokens: 70,
				},
			},
			{
				type: "finish",
				finishReason: "stop",
				providerMetadata: { openai: { responseId: "resp_1" } },
			},
		]);
		expect(calls[0]?.url).toBe("https://api.openai.com/v1/responses");
		expect(calls[0]?.headers.authorization).toBe("Bearer sk-openai");
	});

	it("streams from an OpenAI-compatible provider without an API key", async () => {
		const { stream, calls } = start(
			{
				type: "openai-compatible",
				baseURL: "http://localhost:11434/v1",
				headers: { "x-custom": "1" },
			},
			{ model: "local" },
			[{ kind: "stream", chunks: sseChunks(openaiCompatibleStream) }],
		);
		const events = await collect(stream);
		expect(events.map((event) => event.type)).toEqual([
			"part-start",
			"delta",
			"part-end",
			"usage",
			"finish",
		]);
		expect(calls[0]?.url).toBe("http://localhost:11434/v1/chat/completions");
		expect(calls[0]?.headers.authorization).toBeUndefined();
		expect(calls[0]?.headers["x-custom"]).toBe("1");
	});

	it("passes common params, system, and providerOptions to the request", async () => {
		const { stream, calls } = start(
			anthropic,
			{
				model: "claude-test",
				system: "Be brief.",
				params: { temperature: 0.3, maxOutputTokens: 200 },
				providerOptions: {
					anthropic: { thinking: { type: "enabled", budgetTokens: 1024 } },
				},
			},
			[{ kind: "stream", chunks: sseChunks(anthropicTextStream) }],
		);
		await collect(stream);
		expect(bodyOf(calls)).toMatchObject({
			model: "claude-test",
			max_tokens: 200 + 1024,
			system: [{ type: "text", text: "Be brief." }],
			thinking: { type: "enabled", budget_tokens: 1024 },
		});
	});

	it("matches the AI SDK's reasoning levels", () => {
		expectTypeOf<NonNullable<GenerationParams["reasoning"]>>().toEqualTypeOf<
			NonNullable<LanguageModelCallOptions["reasoning"]>
		>();
	});

	it("sends reasoning as reasoning_effort to an OpenAI-compatible provider", async () => {
		const { stream, calls } = start(
			{ type: "openai-compatible", baseURL: "http://localhost:11434/v1" },
			{ model: "local", params: { reasoning: "low" } },
			[{ kind: "stream", chunks: sseChunks(openaiCompatibleStream) }],
		);
		await collect(stream);
		expect(bodyOf(calls)).toMatchObject({
			model: "local",
			reasoning_effort: "low",
		});
	});

	it("leaves reasoning_effort out when reasoning is unset", async () => {
		const { stream, calls } = start(
			{ type: "openai-compatible", baseURL: "http://localhost:11434/v1" },
			{ model: "local" },
			[{ kind: "stream", chunks: sseChunks(openaiCompatibleStream) }],
		);
		await collect(stream);
		expect(bodyOf(calls)).not.toHaveProperty("reasoning_effort");
	});

	it("sends reasoning provider metadata back to the provider", async () => {
		const { stream, calls } = start(
			anthropic,
			{ model: "claude-test" },
			[{ kind: "stream", chunks: sseChunks(anthropicTextStream) }],
			{
				messages: [
					{ role: "user", content: [{ type: "text", text: "Hi" }] },
					{
						role: "assistant",
						content: [
							{
								type: "reasoning",
								text: "Thought",
								providerMetadata: { anthropic: { signature: "sig-1" } },
							},
							{ type: "text", text: "Hello" },
						],
					},
					{ role: "user", content: [{ type: "text", text: "Again" }] },
				],
			},
		);
		await collect(stream);
		expect(bodyOf(calls)).toMatchObject({
			messages: [
				{ role: "user", content: [{ type: "text", text: "Hi" }] },
				{
					role: "assistant",
					content: [
						{ type: "thinking", thinking: "Thought", signature: "sig-1" },
						{ type: "text", text: "Hello" },
					],
				},
				{ role: "user", content: [{ type: "text", text: "Again" }] },
			],
		});
	});

	it("loads file parts through loadFile", async () => {
		const mock = mockFetch([
			{ kind: "stream", chunks: sseChunks(anthropicTextStream) },
		]);
		const stream = streamLlm(
			{
				provider: anthropic,
				settings: {
					provider: "p",
					model: "claude-test",
					params: { maxOutputTokens: 100 },
				},
				messages: [
					{
						role: "user",
						content: [
							{
								type: "file",
								blobHash: "a".repeat(64),
								mediaType: "image/png",
							},
							{ type: "text", text: "What is this?" },
						],
					},
				],
				loadFile: () => new Uint8Array([1, 2, 3]),
			},
			{ fetch: mock.fetch },
		);
		await collect(stream);
		expect(bodyOf(mock.calls)).toMatchObject({
			messages: [
				{
					role: "user",
					content: [
						{
							type: "image",
							source: { type: "base64", media_type: "image/png", data: "AQID" },
						},
						{ type: "text", text: "What is this?" },
					],
				},
			],
		});
	});
});

const webFetch = {
	name: "web_fetch",
	description: "Fetches a web page.",
	inputSchema: {
		type: "object",
		properties: { url: { type: "string" } },
		required: ["url"],
		additionalProperties: false,
	},
};

const bodyHash = "b".repeat(64);
const rawHash = "c".repeat(64);

const toolConversation: LlmMessage[] = [
	{ role: "user", content: [{ type: "text", text: "Summarize it" }] },
	{
		role: "assistant",
		content: [
			{ type: "text", text: "Fetching." },
			{
				type: "tool-call",
				toolCallId: "call_1",
				toolName: "web_fetch",
				input: { url: "https://example.com" },
				providerMetadata: { openai: { itemId: "fc_1" } },
			},
			{
				type: "tool-result",
				toolCallId: "call_1",
				toolName: "web_fetch",
				isError: false,
				output: { title: "Example" },
				body: { blobHash: bodyHash, mediaType: "text/markdown" },
				raw: { blobHash: rawHash, mediaType: "text/html" },
			},
			{ type: "text", text: "Done." },
		],
	},
	{ role: "user", content: [{ type: "text", text: "Again" }] },
];

function loadBlobs(): {
	loadBlob: (hash: string) => Uint8Array;
	loaded: string[];
} {
	const loaded: string[] = [];
	const blobs = new Map([
		[bodyHash, "# Example body"],
		[rawHash, "<html>raw page</html>"],
	]);
	return {
		loaded,
		loadBlob: (hash) => {
			loaded.push(hash);
			return new TextEncoder().encode(blobs.get(hash) ?? "");
		},
	};
}

describe("streamLlm tool calls", () => {
	it("returns Anthropic tool_use blocks as tool-call events after the text", async () => {
		const { stream, calls } = start(
			anthropic,
			{ model: "claude-test" },
			[{ kind: "stream", chunks: sseChunks(anthropicToolCallStream) }],
			{ tools: [webFetch] },
		);
		const events = await collect(stream);
		expect(events).toEqual([
			{ type: "part-start", index: 0, partType: "text" },
			{ type: "delta", index: 0, text: "Fetching." },
			{ type: "part-end", index: 0 },
			{
				type: "tool-call",
				index: 1,
				toolCallId: "toolu_01",
				toolName: "web_fetch",
				input: { url: "https://example.com" },
			},
			{
				type: "usage",
				usage: expect.objectContaining({ outputTokens: 30 }),
				providerUsage: expect.anything(),
			},
			expect.objectContaining({ type: "finish", finishReason: "tool-calls" }),
		]);
		// The SDK neither executes the tool nor calls the model again.
		expect(calls).toHaveLength(1);
		expect(bodyOf(calls)).toMatchObject({
			tools: [
				{
					name: "web_fetch",
					description: "Fetches a web page.",
					input_schema: webFetch.inputSchema,
				},
			],
			tool_choice: { type: "auto" },
		});
	});

	it("returns OpenAI function calls with their item IDs", async () => {
		const { stream, calls } = start(
			openai,
			{ model: "gpt-test" },
			[{ kind: "stream", chunks: sseChunks(openaiToolCallStream) }],
			{ tools: [webFetch] },
		);
		const events = await collect(stream);
		expect(events).toEqual([
			{ type: "part-start", index: 0, partType: "text" },
			{ type: "delta", index: 0, text: "Fetching." },
			{
				type: "part-end",
				index: 0,
				providerMetadata: { openai: { itemId: "msg_2" } },
			},
			{
				type: "tool-call",
				index: 1,
				toolCallId: "call_1",
				toolName: "web_fetch",
				input: { url: "https://example.com" },
				providerMetadata: { openai: { itemId: "fc_1" } },
			},
			// Unparsable input is returned as the raw text.
			{
				type: "tool-call",
				index: 2,
				toolCallId: "call_2",
				toolName: "web_fetch",
				input: '{"url":',
				providerMetadata: { openai: { itemId: "fc_2" } },
			},
			{
				type: "usage",
				usage: expect.objectContaining({ outputTokens: 20 }),
				providerUsage: expect.anything(),
			},
			{
				type: "finish",
				finishReason: "tool-calls",
				providerMetadata: { openai: { responseId: "resp_2" } },
			},
		]);
		expect(calls).toHaveLength(1);
		expect(bodyOf(calls)).toMatchObject({
			tools: [
				{
					type: "function",
					name: "web_fetch",
					description: "Fetches a web page.",
					parameters: webFetch.inputSchema,
				},
			],
			tool_choice: "auto",
		});
	});

	it("sends toolChoice none to Anthropic with the tool definitions", async () => {
		const { stream, calls } = start(
			anthropic,
			{ model: "claude-test" },
			[{ kind: "stream", chunks: sseChunks(anthropicTextStream) }],
			{ tools: [webFetch], toolChoice: "none" },
		);
		await collect(stream);
		expect(bodyOf(calls)).toMatchObject({
			tools: [{ name: "web_fetch", input_schema: webFetch.inputSchema }],
			tool_choice: { type: "none" },
		});
	});

	it("sends toolChoice none to OpenAI with the tool definitions", async () => {
		const { stream, calls } = start(
			openai,
			{ model: "gpt-test" },
			[{ kind: "stream", chunks: sseChunks(openaiResponsesStream) }],
			{ tools: [webFetch], toolChoice: "none" },
		);
		await collect(stream);
		expect(bodyOf(calls)).toMatchObject({
			tools: [{ type: "function", name: "web_fetch" }],
			tool_choice: "none",
		});
	});

	it("sends no tools when none are given", async () => {
		const { stream, calls } = start(
			anthropic,
			{ model: "claude-test" },
			[{ kind: "stream", chunks: sseChunks(anthropicTextStream) }],
			{ tools: [], toolChoice: "none" },
		);
		await collect(stream);
		expect(bodyOf(calls)).not.toHaveProperty("tools");
		expect(bodyOf(calls)).not.toHaveProperty("tool_choice");
	});

	it("sends tool calls and results to Anthropic as tool_use and tool_result", async () => {
		const blobs = loadBlobs();
		const { stream, calls } = start(
			anthropic,
			{ model: "claude-test" },
			[{ kind: "stream", chunks: sseChunks(anthropicTextStream) }],
			{
				tools: [webFetch],
				messages: toolConversation,
				loadBlob: blobs.loadBlob,
			},
		);
		await collect(stream);
		expect(bodyOf(calls)).toMatchObject({
			messages: [
				{ role: "user", content: [{ type: "text", text: "Summarize it" }] },
				{
					role: "assistant",
					content: [
						{ type: "text", text: "Fetching." },
						{
							type: "tool_use",
							id: "call_1",
							name: "web_fetch",
							input: { url: "https://example.com" },
						},
					],
				},
				{
					role: "user",
					content: [
						{
							type: "tool_result",
							tool_use_id: "call_1",
							content: '{"title":"Example"}\n\n# Example body',
						},
					],
				},
				{ role: "assistant", content: [{ type: "text", text: "Done." }] },
				{ role: "user", content: [{ type: "text", text: "Again" }] },
			],
		});
		expect(blobs.loaded).toEqual([bodyHash]);
		expect(calls[0]?.body).not.toContain("raw page");
	});

	it("sends tool calls and results to OpenAI as function_call and function_call_output", async () => {
		const blobs = loadBlobs();
		const { stream, calls } = start(
			openai,
			{ model: "gpt-test" },
			[{ kind: "stream", chunks: sseChunks(openaiResponsesStream) }],
			{
				tools: [webFetch],
				messages: toolConversation,
				loadBlob: blobs.loadBlob,
			},
		);
		await collect(stream);
		expect(bodyOf(calls)).toMatchObject({
			input: [
				{
					role: "user",
					content: [{ type: "input_text", text: "Summarize it" }],
				},
				{ role: "assistant", content: "Fetching." },
				{
					type: "function_call",
					call_id: "call_1",
					name: "web_fetch",
					arguments: '{"url":"https://example.com"}',
				},
				{
					type: "function_call_output",
					call_id: "call_1",
					output: '{"title":"Example"}\n\n# Example body',
				},
				{ role: "assistant", content: "Done." },
				{ role: "user", content: [{ type: "input_text", text: "Again" }] },
			],
		});
		expect(blobs.loaded).toEqual([bodyHash]);
		expect(calls[0]?.body).not.toContain("raw page");
	});

	it("sends one functionResponse per call to Gemini before 3", async () => {
		const blobs = loadBlobs();
		const { stream, calls } = start(
			{ type: "google", apiKey: "google-key" },
			{ model: "gemini-2.5-pro" },
			[
				{
					kind: "stream",
					chunks: sseChunks([
						{
							data: {
								candidates: [
									{
										content: { role: "model", parts: [{ text: "Hello" }] },
										finishReason: "STOP",
										index: 0,
									},
								],
							},
						},
					]),
				},
			],
			{
				tools: [webFetch],
				messages: toolConversation,
				loadBlob: blobs.loadBlob,
			},
		);
		await collect(stream);
		expect(bodyOf(calls)).toHaveProperty("contents", [
			{ role: "user", parts: [{ text: "Summarize it" }] },
			{
				role: "model",
				parts: [
					{ text: "Fetching." },
					expect.objectContaining({
						functionCall: expect.objectContaining({ name: "web_fetch" }),
					}),
				],
			},
			{
				role: "user",
				parts: [
					{
						functionResponse: expect.objectContaining({
							name: "web_fetch",
							response: {
								name: "web_fetch",
								content: '{"title":"Example"}\n\n# Example body',
							},
						}),
					},
				],
			},
			{ role: "model", parts: [{ text: "Done." }] },
			{ role: "user", parts: [{ text: "Again" }] },
		]);
	});

	it("sends a tool result to openai-compatible as plain text", async () => {
		const blobs = loadBlobs();
		const { stream, calls } = start(
			{ type: "openai-compatible", baseURL: "http://localhost:1234/v1" },
			{ model: "local-model" },
			[{ kind: "stream", chunks: sseChunks(openaiCompatibleStream) }],
			{
				tools: [webFetch],
				messages: toolConversation,
				loadBlob: blobs.loadBlob,
			},
		);
		await collect(stream);
		expect(bodyOf(calls)).toMatchObject({
			messages: [
				{ role: "user" },
				{ role: "assistant", tool_calls: [{ id: "call_1" }] },
				{
					role: "tool",
					tool_call_id: "call_1",
					content: '{"title":"Example"}\n\n# Example body',
				},
				{ role: "assistant", content: "Done." },
				{ role: "user" },
			],
		});
	});

	it("flags error results as errors to Anthropic", async () => {
		const { stream, calls } = start(
			anthropic,
			{ model: "claude-test" },
			[{ kind: "stream", chunks: sseChunks(anthropicTextStream) }],
			{
				tools: [webFetch],
				messages: [
					{ role: "user", content: [{ type: "text", text: "Fetch" }] },
					{
						role: "assistant",
						content: [
							{
								type: "tool-call",
								toolCallId: "toolu_1",
								toolName: "web_fetch",
								input: '{"url":',
							},
							{
								type: "tool-result",
								toolCallId: "toolu_1",
								toolName: "web_fetch",
								isError: true,
								output: { error: "Invalid input" },
							},
						],
					},
				],
			},
		);
		await collect(stream);
		expect(bodyOf(calls)).toMatchObject({
			messages: [
				{ role: "user" },
				{
					role: "assistant",
					content: [
						{ type: "tool_use", id: "toolu_1", name: "web_fetch", input: {} },
					],
				},
				{
					role: "user",
					content: [
						{
							type: "tool_result",
							tool_use_id: "toolu_1",
							content: '{"error":"Invalid input"}',
							is_error: true,
						},
					],
				},
			],
		});
	});
});

describe("streamLlm raw data", () => {
	it("applies extraBody as a merge patch and records the sent body", async () => {
		const { stream, calls } = start(
			anthropic,
			{
				model: "claude-test",
				params: { temperature: 0.5 },
				extraBody: {
					temperature: null,
					metadata: { user_id: "u-1" },
					custom_flag: true,
				},
			},
			[{ kind: "stream", chunks: sseChunks(anthropicTextStream) }],
		);
		await collect(stream);
		const sent = bodyOf(calls);
		expect(sent).toMatchObject({
			model: "claude-test",
			metadata: { user_id: "u-1" },
			custom_flag: true,
		});
		expect(sent).not.toHaveProperty("temperature");
		expect(stream.raw().requestBody).toBe(calls[0]?.body);
	});

	it("records the response chunks as received", async () => {
		const chunks = sseChunks(anthropicTextStream);
		const { stream } = start(anthropic, { model: "claude-test" }, [
			{ kind: "stream", chunks },
		]);
		await collect(stream);
		const raw = stream.raw();
		expect(raw.attempts).toEqual([
			{
				startedAt: expect.any(Number),
				finishedAt: expect.any(Number),
				status: 200,
				responseChunks: expect.any(Array),
			},
		]);
		const received = raw.attempts[0]?.responseChunks ?? [];
		expect(received.map((chunk) => chunk.data)).toEqual(chunks);
		for (const chunk of received) {
			expect(chunk.t).toBeGreaterThanOrEqual(0);
		}
	});

	it("exposes partial raw data while streaming", async () => {
		const chunks = sseChunks(anthropicTextStream);
		const encoder = new TextEncoder();
		let release: () => void = () => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const stream = streamLlm(
			{
				provider: anthropic,
				settings: { provider: "p", model: "claude-test" },
				messages: userHi,
			},
			{
				fetch: async () => {
					const body = new ReadableStream<Uint8Array>({
						async pull(controller) {
							if (chunks.length === 3) await gate;
							const chunk = chunks.shift();
							if (chunk === undefined) controller.close();
							else controller.enqueue(encoder.encode(chunk));
						},
					});
					return new Response(body, {
						headers: { "content-type": "text/event-stream" },
					});
				},
			},
		);
		await collect(stream, (event) => {
			if (event.type === "delta" && event.text === "Hello") {
				expect(stream.raw().attempts[0]?.responseChunks).toHaveLength(
					anthropicTextStream.length - 3,
				);
				release();
			}
		});
		expect(stream.raw().attempts[0]?.responseChunks).toHaveLength(
			anthropicTextStream.length,
		);
	});
});

describe("streamLlm retries", () => {
	it("retries a 429 after the retry-after delay and logs each attempt", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const { stream, calls } = start(anthropic, { model: "claude-test" }, [
			{
				kind: "body",
				status: 429,
				body: rateLimitBody,
				headers: { "retry-after": "2" },
			},
			{ kind: "stream", chunks: sseChunks(anthropicTextStream) },
		]);
		const events = await collect(stream, async (event) => {
			if (event.type === "retrying") {
				await vi.advanceTimersByTimeAsync(event.delayMs);
			}
		});
		expect(events[0]).toEqual({
			type: "retrying",
			attempt: 1,
			delayMs: 2000,
			reason: "HTTP 429",
		});
		expect(events.at(-1)).toMatchObject({
			type: "finish",
			finishReason: "stop",
		});
		expect(calls).toHaveLength(2);
		expect(calls[1]?.body).toBe(calls[0]?.body);
		const { attempts } = stream.raw();
		expect(attempts).toEqual([
			{
				startedAt: expect.any(Number),
				finishedAt: expect.any(Number),
				status: 429,
				error: `HTTP 429: ${rateLimitBody}`,
				responseChunks: [{ t: expect.any(Number), data: rateLimitBody }],
			},
			{
				startedAt: expect.any(Number),
				finishedAt: expect.any(Number),
				status: 200,
				responseChunks: expect.any(Array),
			},
		]);
		expect(
			attempts[1]?.responseChunks.map((chunk) => chunk.data).join(""),
		).toBe(sseChunks(anthropicTextStream).join(""));
	});

	it("keeps the whole body of a retried attempt in its own chunks", async () => {
		const body = `unavailable ${"x".repeat(3000)}`;
		const { stream } = start(
			anthropic,
			{ model: "claude-test" },
			[
				{ kind: "body", status: 503, body },
				{ kind: "stream", chunks: sseChunks(anthropicTextStream) },
			],
			{ retry: { baseDelayMs: 1 } },
		);
		await collect(stream);
		const attempts = stream.raw().attempts;
		const [retried, last] = attempts;
		expect(retried?.error).toBe(`HTTP 503: ${body.slice(0, 2000)}...`);
		expect(retried?.responseChunks.map((chunk) => chunk.data)).toEqual([body]);
		expect(last?.responseChunks.map((chunk) => chunk.data).join("")).toBe(
			sseChunks(anthropicTextStream).join(""),
		);
		// Each chunk's time is from its attempt's start.
		for (const attempt of attempts) {
			for (const chunk of attempt.responseChunks) {
				expect(chunk.t).toBeGreaterThan(0);
				expect(attempt.startedAt + chunk.t).toBeLessThanOrEqual(
					attempt.finishedAt ?? 0,
				);
			}
		}
	});

	it("uses exponential backoff with jitter and gives up after 3 retries", async () => {
		const { stream, calls } = start(
			anthropic,
			{ model: "claude-test" },
			[
				{ kind: "body", status: 503, body: "unavailable" },
				{ kind: "network-error", error: new TypeError("fetch failed") },
				{ kind: "body", status: 529, body: "overloaded" },
				{ kind: "body", status: 500, body: JSON.stringify({ error: "boom" }) },
			],
			{ retry: { baseDelayMs: 1 }, random: () => 1 },
		);
		const events = await collect(stream);
		expect(events).toEqual([
			{ type: "retrying", attempt: 1, delayMs: 1, reason: "HTTP 503" },
			{
				type: "retrying",
				attempt: 2,
				delayMs: 2,
				reason: "network error: fetch failed",
			},
			{ type: "retrying", attempt: 3, delayMs: 5, reason: "HTTP 529" },
			{
				type: "error",
				code: "server_error",
				message: expect.any(String),
				status: 500,
				details: { error: "boom" },
				retryable: true,
			},
		]);
		expect(calls).toHaveLength(4);
		expect(stream.raw().attempts.map((attempt) => attempt.status)).toEqual([
			503,
			undefined,
			529,
			500,
		]);
	});

	it("fails immediately when retry-after exceeds the limit", async () => {
		const { stream, calls } = start(anthropic, { model: "claude-test" }, [
			{
				kind: "body",
				status: 429,
				body: rateLimitBody,
				headers: { "retry-after": "120" },
			},
		]);
		const events = await collect(stream);
		expect(events).toEqual([
			{
				type: "error",
				code: "rate_limited",
				message: "Rate limited",
				status: 429,
				details: JSON.parse(rateLimitBody),
				retryable: true,
			},
		]);
		expect(calls).toHaveLength(1);
		expect(stream.raw().attempts).toHaveLength(1);
	});

	it("does not retry a 429 caused by insufficient quota", async () => {
		const quotaBody = JSON.stringify({
			error: {
				message: "You exceeded your current quota.",
				type: "insufficient_quota",
				param: null,
				code: "insufficient_quota",
			},
		});
		const { stream, calls } = start(openai, { model: "gpt-test" }, [
			{ kind: "body", status: 429, body: quotaBody },
		]);
		const events = await collect(stream);
		expect(events).toEqual([
			{
				type: "error",
				code: "quota_exceeded",
				message: "You exceeded your current quota.",
				status: 429,
				details: JSON.parse(quotaBody),
				retryable: false,
			},
		]);
		expect(calls).toHaveLength(1);
	});

	it("fails a 400 immediately with the provider's error body in details", async () => {
		const errorBody = {
			type: "error",
			error: {
				type: "invalid_request_error",
				message: "max_tokens: field required",
			},
		};
		const { stream, calls } = start(anthropic, { model: "claude-test" }, [
			{ kind: "body", status: 400, body: JSON.stringify(errorBody) },
		]);
		const events = await collect(stream);
		expect(events).toEqual([
			{
				type: "error",
				code: "invalid_request",
				message: "max_tokens: field required",
				status: 400,
				details: errorBody,
				retryable: false,
			},
		]);
		expect(calls).toHaveLength(1);
		const raw = stream.raw();
		expect(raw.attempts).toEqual([
			expect.objectContaining({
				status: 400,
				responseChunks: [
					{ t: expect.any(Number), data: JSON.stringify(errorBody) },
				],
			}),
		]);
	});

	it("aborts immediately while waiting to retry", async () => {
		const controller = new AbortController();
		const { stream, calls } = start(
			anthropic,
			{ model: "claude-test" },
			[
				{
					kind: "body",
					status: 429,
					body: rateLimitBody,
					headers: { "retry-after": "30" },
				},
				{ kind: "stream", chunks: sseChunks(anthropicTextStream) },
			],
			{ signal: controller.signal },
		);
		const startedAt = Date.now();
		const events = await collect(stream, (event) => {
			if (event.type === "retrying") controller.abort();
		});
		expect(Date.now() - startedAt).toBeLessThan(2000);
		expect(events).toEqual([
			{ type: "retrying", attempt: 1, delayMs: 30_000, reason: "HTTP 429" },
			{
				type: "error",
				code: "aborted",
				message: "Generation aborted",
				retryable: false,
			},
		]);
		expect(calls).toHaveLength(1);
		expect(stream.raw().attempts).toHaveLength(1);
	});
});

describe("streamLlm mid-stream errors", () => {
	it("ends with an error event on a provider error event without retrying", async () => {
		const { stream, calls } = start(anthropic, { model: "claude-test" }, [
			{
				kind: "stream",
				chunks: sseChunks([
					...anthropicTextStream.slice(0, 3),
					{
						event: "error",
						data: {
							type: "error",
							error: { type: "overloaded_error", message: "Overloaded" },
						},
					},
				]),
			},
			{ kind: "stream", chunks: sseChunks(anthropicTextStream) },
		]);
		const events = await collect(stream);
		expect(events).toEqual([
			{ type: "part-start", index: 0, partType: "text" },
			{ type: "delta", index: 0, text: "Hello" },
			{
				type: "error",
				code: "stream_error",
				message: "Overloaded",
				status: 529,
				details: { type: "overloaded_error", message: "Overloaded" },
				retryable: true,
			},
		]);
		expect(calls).toHaveLength(1);
	});

	it("ends with an error event when the connection drops", async () => {
		const { stream, calls } = start(anthropic, { model: "claude-test" }, [
			{
				kind: "stream",
				chunks: sseChunks(anthropicTextStream.slice(0, 3)),
				error: new TypeError("terminated"),
			},
			{ kind: "stream", chunks: sseChunks(anthropicTextStream) },
		]);
		const events = await collect(stream);
		expect(events.slice(0, 2)).toEqual([
			{ type: "part-start", index: 0, partType: "text" },
			{ type: "delta", index: 0, text: "Hello" },
		]);
		expect(events[2]).toMatchObject({
			type: "error",
			code: "stream_error",
			retryable: true,
		});
		expect(events).toHaveLength(3);
		expect(calls).toHaveLength(1);
		expect(stream.raw().attempts).toEqual([
			expect.objectContaining({ status: 200, error: "terminated" }),
		]);
	});

	const googleTruncated: SseEvent[] = [
		{
			data: {
				candidates: [
					{ content: { role: "model", parts: [{ text: "Hello" }] }, index: 0 },
				],
			},
		},
	];

	it.each([
		["Anthropic", anthropic, anthropicTextStream.slice(0, 3), "Hello"],
		["OpenAI", openai, openaiResponsesStream.slice(0, 8), "Hi"],
		[
			"Google",
			{ type: "google", apiKey: "google-key" } satisfies ResolvedProvider,
			googleTruncated,
			"Hello",
		],
	])(
		"ends with an error when the %s stream closes early",
		async (_, provider, sse, last) => {
			const { stream, calls } = start(provider, {}, [
				{ kind: "stream", chunks: sseChunks(sse) },
			]);
			const events = await collect(stream);
			expect(events.findLast((event) => event.type === "delta")).toMatchObject({
				text: last,
			});
			expect(events.slice(-2)).toEqual([
				expect.objectContaining({ type: "usage" }),
				{
					type: "error",
					code: "stream_error",
					message: "The response ended before it was complete",
					retryable: true,
				},
			]);
			expect(events.map((event) => event.type)).not.toContain("finish");
			expect(calls).toHaveLength(1);
		},
	);

	it("aborts an in-flight stream when iteration stops early", async () => {
		let cancelled = false;
		const stream = streamLlm(
			{
				provider: anthropic,
				settings: { provider: "p", model: "claude-test" },
				messages: userHi,
			},
			{
				fetch: async (_input, init) => {
					const encoder = new TextEncoder();
					const chunks = sseChunks(anthropicTextStream.slice(0, 3));
					const body = new ReadableStream<Uint8Array>({
						pull(controller) {
							const chunk = chunks.shift();
							if (chunk !== undefined)
								controller.enqueue(encoder.encode(chunk));
						},
						cancel() {
							cancelled = true;
						},
					});
					init?.signal?.addEventListener("abort", () => {
						cancelled = true;
					});
					return new Response(body, {
						headers: { "content-type": "text/event-stream" },
					});
				},
			},
		);
		for await (const event of stream) {
			if (event.type === "delta") break;
		}
		await vi.waitFor(() => expect(cancelled).toBe(true));
	});

	it("reports a configuration error as an error event", async () => {
		const { stream, calls } = start(
			{ type: "openai-compatible" },
			{ model: "local" },
			[],
		);
		expect(await collect(stream)).toEqual([
			{
				type: "error",
				code: "invalid_config",
				message: "openai-compatible providers require a baseURL",
				retryable: false,
			},
		]);
		expect(calls).toHaveLength(0);
	});
});

describe("streamLlm Anthropic thinking binding", () => {
	const BETA = "thinking-binding-controls-2026-08-01";
	const afterThinking: LlmMessage[] = [
		...userHi,
		{
			role: "assistant",
			content: [
				{
					type: "reasoning",
					text: "Thought",
					providerMetadata: { anthropic: { signature: "sig-1" } },
				},
				{ type: "text", text: "Hello" },
			],
		},
		{ role: "user", content: [{ type: "text", text: "Again" }] },
	];

	async function send(settings: Partial<GenerationSettings>) {
		const { stream, calls } = start(
			anthropic,
			settings,
			[{ kind: "stream", chunks: sseChunks(anthropicTextStream) }],
			{ messages: afterThinking },
		);
		const events = await collect(stream);
		expect(events.at(-1)).toMatchObject({ type: "finish" });
		return {
			body: bodyOf(calls),
			betas: (calls[0]?.headers["anthropic-beta"] ?? "").split(","),
		};
	}

	it.each(["claude-opus-5-6", "claude-sonnet-5-5", "claude-mythos-5-2"])(
		"has %s drop invalidated thinking and keeps the effort",
		async (model) => {
			const { body, betas } = await send({
				model,
				params: { reasoning: "high" },
			});
			expect(body).toMatchObject({
				thinking: {
					type: "adaptive",
					display: "summarized",
					block_binding: { prefix_mismatch_behavior: "drop_block" },
				},
				output_config: { effort: "high" },
			});
			expect(JSON.stringify(body)).toContain("sig-1");
			expect(betas).toContain(BETA);
		},
	);

	it.each([
		"claude-opus-5-6",
		"claude-sonnet-5-6",
		"claude-mythos-5-1",
		"claude-mythos-5-2",
		"claude-opus-5-5",
		"claude-fable-5-2",
	])(
		"asks %s for low effort and past thinking with reasoning none",
		async (model) => {
			const { body, betas } = await send({
				model,
				params: { reasoning: "none" },
			});
			expect(body).toMatchObject({
				thinking: {
					type: "adaptive",
					block_binding: { prefix_mismatch_behavior: "drop_block" },
				},
				output_config: { effort: "low" },
			});
			expect(JSON.stringify(body)).toContain("sig-1");
			expect(betas).toContain(BETA);
		},
	);

	it.each(["claude-fable-5", "claude-mythos-5", "claude-mythos-preview"])(
		"asks %s for low effort without the binding with reasoning none",
		async (model) => {
			const { body, betas } = await send({
				model,
				params: { reasoning: "none" },
			});
			expect(body).toHaveProperty("output_config", { effort: "low" });
			expect(body).not.toHaveProperty("thinking");
			expect(JSON.stringify(body)).toContain("sig-1");
			expect(betas).not.toContain(BETA);
		},
	);

	it.each(["claude-opus-5-6", "claude-mythos-5"])(
		"does not send %s a configured thinking disabled",
		async (model) => {
			const { body } = await send({
				model,
				providerOptions: { anthropic: { thinking: { type: "disabled" } } },
			});
			expect(body).toHaveProperty("output_config", { effort: "low" });
			expect(JSON.stringify(body)).not.toContain("disabled");
		},
	);

	it.each([
		["claude-haiku-5-5", "disabled"],
		["claude-sonnet-5-5", "between_tools"],
	])(
		"sends %s thinking %s without past thinking with reasoning none",
		async (model, type) => {
			const { body, betas } = await send({
				model,
				params: { reasoning: "none" },
			});
			expect(body).toHaveProperty("thinking", { type });
			expect(body).toMatchObject({
				messages: [
					{ role: "user" },
					{ role: "assistant", content: [{ type: "text", text: "Hello" }] },
					{ role: "user" },
				],
			});
			expect(JSON.stringify(body)).not.toContain("block_binding");
			expect(JSON.stringify(body)).not.toContain("sig-1");
			expect(betas).not.toContain(BETA);
		},
	);

	it("leaves out the binding when the extra body turns thinking off", async () => {
		const { body, betas } = await send({
			model: "claude-haiku-5-5",
			extraBody: { thinking: { type: "disabled" } },
		});
		expect(body).toHaveProperty("thinking", { type: "disabled" });
		expect(JSON.stringify(body)).not.toContain("sig-1");
		expect(betas).not.toContain(BETA);
	});

	it("sends other models no binding", async () => {
		const { body, betas } = await send({
			model: "claude-opus-5",
			params: { reasoning: "high" },
		});
		expect(body).toHaveProperty("thinking", {
			type: "adaptive",
			display: "summarized",
		});
		expect(JSON.stringify(body)).toContain("sig-1");
		expect(betas).not.toContain(BETA);
	});
});

describe("streamLlm openai continuations", () => {
	const encrypted: LlmMessage["content"][number] = {
		type: "reasoning",
		text: "Thought",
		providerMetadata: {
			openai: { itemId: "rs_1", reasoningEncryptedContent: "enc-1" },
		},
	};
	const unencrypted: LlmMessage["content"][number] = {
		type: "reasoning",
		text: "Stored thought",
		providerMetadata: {
			openai: { itemId: "rs_0", reasoningEncryptedContent: null },
		},
	};
	const again: LlmMessage = {
		role: "user",
		content: [{ type: "text", text: "Again" }],
	};

	async function send(
		model: string,
		content: LlmMessage["content"],
		options: StartOptions = {},
	) {
		const { stream, calls } = start(
			openai,
			{ model },
			[{ kind: "stream", chunks: sseChunks(openaiResponsesStream) }],
			{
				messages: [...userHi, { role: "assistant", content }, again],
				...options,
			},
		);
		const events = await collect(stream);
		expect(events.at(-1)).toMatchObject({ type: "finish" });
		expect(calls[0]?.body).not.toContain("item_reference");
		return bodyOf(calls);
	}

	it("sends the encrypted reasoning itself", async () => {
		const body = await send("gpt-5.6-sol", [
			encrypted,
			{ type: "text", text: "Hello" },
		]);
		expect(body).toMatchObject({
			store: false,
			include: ["reasoning.encrypted_content"],
		});
		expect(body).toHaveProperty("input", [
			{ role: "user", content: [{ type: "input_text", text: "Hi" }] },
			{
				type: "reasoning",
				id: "rs_1",
				encrypted_content: "enc-1",
				summary: [{ type: "summary_text", text: "Thought" }],
			},
			{ role: "assistant", content: "Hello" },
			{ role: "user", content: [{ type: "input_text", text: "Again" }] },
		]);
	});

	it("sends only the text of a reply without encrypted reasoning", async () => {
		const body = await send("gpt-5.6-sol", [
			unencrypted,
			{ type: "text", text: "Hello" },
		]);
		expect(body).toHaveProperty("input", [
			{ role: "user", content: [{ type: "input_text", text: "Hi" }] },
			{ role: "assistant", content: "Hello" },
			{ role: "user", content: [{ type: "input_text", text: "Again" }] },
		]);
	});

	it("asks other models for no encrypted reasoning", async () => {
		const body = await send("gpt-4.1", [{ type: "text", text: "Hello" }]);
		expect(body).toMatchObject({ store: false });
		expect(body).not.toHaveProperty("include");
	});

	it("sends the reasoning and tool calls of a reply themselves", async () => {
		const body = await send(
			"gpt-5.6-sol",
			[encrypted, ...(toolConversation[1]?.content ?? [])],
			{ tools: [webFetch], loadBlob: loadBlobs().loadBlob },
		);
		expect(body).toMatchObject({
			input: [
				{ role: "user" },
				{ type: "reasoning", id: "rs_1", encrypted_content: "enc-1" },
				{ role: "assistant", content: "Fetching." },
				{
					type: "function_call",
					call_id: "call_1",
					name: "web_fetch",
					arguments: '{"url":"https://example.com"}',
				},
				{ type: "function_call_output", call_id: "call_1" },
				{ role: "assistant", content: "Done." },
				{ role: "user" },
			],
		});
	});

	it("sends the text of a reply as text with its phase", async () => {
		const textWith = (text: string, phase: string) => ({
			type: "text" as const,
			text,
			providerMetadata: { openai: { itemId: `msg_${phase}`, phase } },
		});
		const input = [
			{ role: "assistant", content: "Looking.", phase: "commentary" },
			{ role: "assistant", content: "Hello", phase: "final_answer" },
		];
		for (const model of ["gpt-5.6-sol", "gpt-4.1"]) {
			const body = await send(model, [
				textWith("Looking.", "commentary"),
				textWith("Hello", "final_answer"),
			]);
			expect(body).toHaveProperty("input", [
				{ role: "user", content: [{ type: "input_text", text: "Hi" }] },
				...input,
				{ role: "user", content: [{ type: "input_text", text: "Again" }] },
			]);
		}
	});
});

describe("streamLlm google continuations", () => {
	const google: ResolvedProvider = { type: "google", apiKey: "google-key" };

	function googleStream(...parts: JsonObject[]): SseEvent[] {
		return parts.map((part, index) => ({
			data: {
				candidates: [
					{
						content: { role: "model", parts: [part] },
						index: 0,
						...(index === parts.length - 1 ? { finishReason: "STOP" } : {}),
					},
				],
			},
		}));
	}

	it("sends the thought signature of a text back", async () => {
		const first = start(google, { model: "gemini-3-pro" }, [
			{
				kind: "stream",
				chunks: sseChunks(
					googleStream(
						{ text: "Hel" },
						{ text: "lo" },
						{ text: "", thoughtSignature: "sig-text" },
					),
				),
			},
		]);
		const events = await collect(first.stream);
		const metadata = { google: { thoughtSignature: "sig-text" } };
		expect(events.slice(0, 4)).toEqual([
			{ type: "part-start", index: 0, partType: "text" },
			{ type: "delta", index: 0, text: "Hel" },
			{ type: "delta", index: 0, text: "lo" },
			{ type: "part-end", index: 0, providerMetadata: metadata },
		]);

		const second = start(
			google,
			{ model: "gemini-3-pro" },
			[
				{
					kind: "stream",
					chunks: sseChunks(googleStream({ text: "Hello again" })),
				},
			],
			{
				messages: [
					...userHi,
					{
						role: "assistant",
						content: [
							{ type: "text", text: "Hello", providerMetadata: metadata },
						],
					},
					// Saved before texts had metadata.
					{ role: "user", content: [{ type: "text", text: "Again" }] },
					{ role: "assistant", content: [{ type: "text", text: "Old" }] },
					{ role: "user", content: [{ type: "text", text: "More" }] },
				],
			},
		);
		await collect(second.stream);
		expect(bodyOf(second.calls)).toHaveProperty("contents", [
			{ role: "user", parts: [{ text: "Hi" }] },
			{
				role: "model",
				parts: [{ text: "Hello", thoughtSignature: "sig-text" }],
			},
			{ role: "user", parts: [{ text: "Again" }] },
			{ role: "model", parts: [{ text: "Old" }] },
			{ role: "user", parts: [{ text: "More" }] },
		]);
	});
});

describe("streamLlm chatgpt", () => {
	it("sends store: false and encrypted reasoning without unsupported params", async () => {
		const { stream, calls } = start(
			chatgpt,
			{
				model: "gpt-6.2-sol",
				params: {
					temperature: 0.5,
					topP: 0.9,
					maxOutputTokens: 100,
					reasoning: "high",
				},
				providerOptions: {
					openai: {
						store: true,
						include: ["file_search_call.results"],
						textVerbosity: "low",
					},
				},
				extraBody: { prompt_cache_key: "conv-1" },
			},
			[{ kind: "stream", chunks: sseChunks(openaiResponsesStream) }],
		);
		await collect(stream);
		expect(calls[0]?.url).toBe("https://api.openai.com/v1/responses");
		expect(calls[0]?.headers.authorization).toBe("Bearer chatgpt-access-token");
		const body = bodyOf(calls);
		expect(body).toMatchObject({
			model: "gpt-6.2-sol",
			store: false,
			stream: true,
			include: ["file_search_call.results", "reasoning.encrypted_content"],
			reasoning: { effort: "high" },
			text: { verbosity: "low" },
			prompt_cache_key: "conv-1",
		});
		expect(body).not.toHaveProperty("temperature");
		expect(body).not.toHaveProperty("top_p");
		expect(body).not.toHaveProperty("max_output_tokens");
	});

	it("adds the encrypted reasoning when no providerOptions are set", async () => {
		const { stream, calls } = start(chatgpt, { model: "gpt-5.6-sol" }, [
			{ kind: "stream", chunks: sseChunks(openaiResponsesStream) },
		]);
		await collect(stream);
		expect(bodyOf(calls)).toMatchObject({
			store: false,
			include: ["reasoning.encrypted_content"],
		});
		expect(bodyOf(calls)).not.toHaveProperty("max_output_tokens");
	});

	it("reads a stream that has no Content-Type", async () => {
		const { stream } = start(chatgpt, { model: "gpt-6.2-sol" }, [
			{
				kind: "stream",
				chunks: sseChunks(openaiResponsesStream),
				headers: {},
			},
		]);
		const events = await collect(stream);
		expect(events.map((event) => event.type)).toEqual([
			"part-start",
			"delta",
			"part-end",
			"part-start",
			"delta",
			"delta",
			"part-end",
			"usage",
			"finish",
		]);
		expect(events.at(-1)).toMatchObject({ finishReason: "stop" });
	});

	it("sends encrypted reasoning and tool calls back in the next step", async () => {
		const first = start(
			chatgpt,
			{ model: "gpt-6.2-sol" },
			[{ kind: "stream", chunks: sseChunks(openaiReasoningToolCallStream) }],
			{ tools: [webFetch] },
		);
		const events = await collect(first.stream);
		const reasoningEnd = events.find((event) => event.type === "part-end");
		const call = events.find((event) => event.type === "tool-call");
		if (reasoningEnd?.type !== "part-end" || call?.type !== "tool-call") {
			throw new Error("missing reasoning or tool call");
		}
		expect(reasoningEnd.providerMetadata).toEqual({
			openai: { itemId: "rs_3", reasoningEncryptedContent: "enc-reasoning-3" },
		});

		const second = start(
			chatgpt,
			{ model: "gpt-6.2-sol" },
			[{ kind: "stream", chunks: sseChunks(openaiResponsesStream) }],
			{
				tools: [webFetch],
				messages: [
					...userHi,
					{
						role: "assistant",
						content: [
							{
								type: "reasoning",
								text: "Need the page",
								...(reasoningEnd.providerMetadata === undefined
									? {}
									: { providerMetadata: reasoningEnd.providerMetadata }),
							},
							{
								type: "tool-call",
								toolCallId: call.toolCallId,
								toolName: call.toolName,
								input: call.input,
								...(call.providerMetadata === undefined
									? {}
									: { providerMetadata: call.providerMetadata }),
							},
							{
								type: "tool-result",
								toolCallId: call.toolCallId,
								toolName: call.toolName,
								isError: false,
								output: { title: "Example" },
							},
						],
					},
				],
			},
		);
		await collect(second.stream);
		expect(bodyOf(second.calls)).toMatchObject({
			store: false,
			input: [
				{ role: "user", content: [{ type: "input_text", text: "Hi" }] },
				{
					type: "reasoning",
					id: "rs_3",
					encrypted_content: "enc-reasoning-3",
					summary: [{ type: "summary_text", text: "Need the page" }],
				},
				{
					type: "function_call",
					call_id: "call_3",
					name: "web_fetch",
					arguments: '{"url":"https://example.com"}',
				},
				{
					type: "function_call_output",
					call_id: "call_3",
				},
			],
		});
	});
});

describe("streamLlm chatgpt errors", () => {
	const usageLimit = {
		message: "You've hit your usage limit.",
		type: "usage_limit_reached",
		code: "subscription_sharing_usage_limit_exceeded",
		param: null,
	};
	const usageHint =
		" Check your ChatGPT plan usage at https://chatgpt.com/settings/usage";

	it("does not retry a 429 caused by the plan's usage limit", async () => {
		const body = JSON.stringify({ error: usageLimit });
		const { stream, calls } = start(chatgpt, { model: "gpt-6.2-sol" }, [
			{ kind: "body", status: 429, body, headers: { "retry-after": "1" } },
			{ kind: "stream", chunks: sseChunks(openaiResponsesStream) },
		]);
		expect(await collect(stream)).toEqual([
			{
				type: "error",
				code: "quota_exceeded",
				message: `You've hit your usage limit.${usageHint}`,
				status: 429,
				details: { error: usageLimit },
				retryable: false,
			},
		]);
		expect(calls).toHaveLength(1);
	});

	function responseFailed(sequence: number): SseEvent {
		return {
			event: "response.failed",
			data: {
				type: "response.failed",
				sequence_number: sequence,
				response: {
					id: "resp_1",
					status: "failed",
					error: { code: usageLimit.code, message: usageLimit.message },
					incomplete_details: null,
				},
			},
		};
	}

	it("reports the usage limit in a response.failed event before any output", async () => {
		const { stream, calls } = start(chatgpt, { model: "gpt-6.2-sol" }, [
			{
				kind: "stream",
				chunks: sseChunks([
					...openaiResponsesStream.slice(0, 1),
					responseFailed(1),
				]),
			},
			{ kind: "stream", chunks: sseChunks(openaiResponsesStream) },
		]);
		const events = await collect(stream);
		expect(events).toEqual([
			expect.objectContaining({
				type: "error",
				code: "quota_exceeded",
				message: `You've hit your usage limit.${usageHint}`,
				retryable: false,
			}),
		]);
		expect(calls).toHaveLength(1);
	});

	it("reports the usage limit in a response.failed event during the output", async () => {
		const { stream, calls } = start(chatgpt, { model: "gpt-6.2-sol" }, [
			{
				kind: "stream",
				chunks: sseChunks([
					...openaiResponsesStream.slice(0, 1),
					...openaiResponsesStream.slice(6, 8),
					responseFailed(8),
				]),
			},
		]);
		const events = await collect(stream);
		expect(events.slice(0, 2)).toEqual([
			{ type: "part-start", index: 0, partType: "text" },
			{ type: "delta", index: 0, text: "Hi" },
		]);
		expect(events.at(-1)).toMatchObject({
			type: "error",
			code: "quota_exceeded",
			message: `You've hit your usage limit.${usageHint}`,
			details: {
				type: "response.failed",
				response: {
					error: { code: usageLimit.code, message: usageLimit.message },
				},
			},
			retryable: false,
		});
		expect(calls).toHaveLength(1);
	});

	it("keeps the parameter of an unsupported capability in details", async () => {
		const body = {
			error: {
				message: "Hosted tools are not supported.",
				type: "invalid_request_error",
				code: "subscription_sharing_unsupported_capability",
				param: "tools[0].type",
			},
		};
		const { stream } = start(chatgpt, { model: "gpt-6.2-sol" }, [
			{ kind: "body", status: 400, body: JSON.stringify(body) },
		]);
		expect(await collect(stream)).toEqual([
			{
				type: "error",
				code: "invalid_request",
				message: "Hosted tools are not supported.",
				status: 400,
				details: body,
				retryable: false,
			},
		]);
	});

	it("treats invalid users and unauthorized contexts as authentication failures", async () => {
		for (const [status, code] of [
			[401, "subscription_sharing_invalid_user"],
			[403, "chatpass_v2_scope_not_authorized"],
			[403, "chatpass_v2_invalid_authorization_context"],
		] as const) {
			const body = {
				error: { message: "Not allowed", type: "invalid_request_error", code },
			};
			const { stream } = start(chatgpt, { model: "gpt-6.2-sol" }, [
				{ kind: "body", status, body: JSON.stringify(body) },
			]);
			expect(await collect(stream), code).toEqual([
				{
					type: "error",
					code: "authentication_failed",
					message: "Not allowed",
					status,
					details: body,
					retryable: false,
				},
			]);
		}
	});

	it("takes the message from a {detail} error body", async () => {
		const body = { detail: "Unsupported parameter: temperature" };
		const { stream } = start(chatgpt, { model: "gpt-6.2-sol" }, [
			{ kind: "body", status: 400, body: JSON.stringify(body) },
		]);
		expect(await collect(stream)).toEqual([
			{
				type: "error",
				code: "invalid_request",
				message: "Unsupported parameter: temperature",
				status: 400,
				details: body,
				retryable: false,
			},
		]);
	});

	it("retries while the plan's usage is unavailable", async () => {
		const body = JSON.stringify({
			error: {
				message: "Usage is temporarily unavailable.",
				type: "server_error",
				code: "subscription_sharing_usage_unavailable",
			},
		});
		const { stream, calls } = start(chatgpt, { model: "gpt-6.2-sol" }, [
			{ kind: "body", status: 503, body, headers: { "retry-after": "0" } },
			{ kind: "stream", chunks: sseChunks(openaiResponsesStream) },
		]);
		const events = await collect(stream);
		expect(events[0]).toEqual({
			type: "retrying",
			attempt: 1,
			delayMs: 0,
			reason: "HTTP 503",
		});
		expect(events.at(-1)).toMatchObject({ type: "finish" });
		expect(calls).toHaveLength(2);
	});
});

describe("streamLlm hosted tools", () => {
	const webSearch = (options: JsonObject = {}): ContextTool => ({
		name: "web_search",
		description: "Search",
		inputSchema: { type: "object", properties: {} },
		hosted: { options },
	});
	const found = {
		action: { type: "search", queries: ["node.js latest lts"] },
		sources: [
			{ type: "url", url: "https://nodejs.org/en/download" },
			{ type: "url", url: "https://example.com/node" },
		],
	};

	it.each([openai, chatgpt])(
		"sends the options in the provider's form next to the functions ($type)",
		async (provider) => {
			const { stream, calls } = start(
				provider,
				{ model: "gpt-6-luna" },
				[{ kind: "stream", chunks: sseChunks(openaiResponsesStream) }],
				{
					tools: [
						webFetch,
						webSearch({
							searchContextSize: "low",
							externalWebAccess: false,
							allowedDomains: "nodejs.org, example.com\nexample.org",
							blockedDomains: "bad.example",
							country: "jp",
							timezone: "Asia/Tokyo",
						}),
					],
				},
			);
			await collect(stream);
			expect(bodyOf(calls)).toMatchObject({
				store: false,
				tool_choice: "auto",
				include: expect.arrayContaining([
					"web_search_call.action.sources",
					"reasoning.encrypted_content",
				]),
			});
			expect(bodyOf(calls)).toHaveProperty("tools", [
				expect.objectContaining({ type: "function", name: "web_fetch" }),
				{
					type: "web_search",
					search_context_size: "low",
					external_web_access: false,
					filters: {
						allowed_domains: ["nodejs.org", "example.com", "example.org"],
						blocked_domains: ["bad.example"],
					},
					user_location: {
						type: "approximate",
						country: "JP",
						timezone: "Asia/Tokyo",
					},
				},
			]);
		},
	);

	it("sends nothing for options that are not set", async () => {
		const unset: JsonObject[] = [
			{},
			{ allowedDomains: " ", blockedDomains: "" },
		];
		for (const options of unset) {
			const { stream, calls } = start(
				chatgpt,
				{},
				[{ kind: "stream", chunks: sseChunks(openaiResponsesStream) }],
				{ tools: [webSearch(options)] },
			);
			await collect(stream);
			expect(bodyOf(calls)).toHaveProperty("tools", [{ type: "web_search" }]);
		}
	});

	it("returns the searches and opened pages with their results", async () => {
		const { stream } = start(
			chatgpt,
			{},
			[{ kind: "stream", chunks: sseChunks(openaiWebSearchStream) }],
			{ tools: [webSearch()] },
		);
		const events = await collect(stream);
		expect(events).toEqual([
			{
				type: "tool-call",
				index: 0,
				toolCallId: "ws_1",
				toolName: "web_search",
				input: {},
				providerExecuted: true,
			},
			{
				type: "tool-result",
				index: 1,
				toolCallId: "ws_1",
				toolName: "web_search",
				output: found,
				isError: false,
			},
			{
				type: "tool-call",
				index: 2,
				toolCallId: "ws_2",
				toolName: "web_search",
				input: {},
				providerExecuted: true,
			},
			{
				type: "tool-result",
				index: 3,
				toolCallId: "ws_2",
				toolName: "web_search",
				output: {
					action: { type: "openPage", url: "https://nodejs.org/en/download" },
				},
				isError: false,
			},
			{ type: "part-start", index: 4, partType: "text" },
			{ type: "delta", index: 4, text: openaiWebSearchText },
			{
				type: "part-end",
				index: 4,
				providerMetadata: {
					openai: expect.objectContaining({
						annotations: [expect.objectContaining({ type: "url_citation" })],
					}),
				},
			},
			expect.objectContaining({ type: "usage" }),
			expect.objectContaining({ type: "finish", finishReason: "stop" }),
		]);
	});

	it("returns a failed search as an error result", async () => {
		const { stream } = start(
			chatgpt,
			{},
			[{ kind: "stream", chunks: sseChunks(openaiFailedWebSearchStream) }],
			{ tools: [webSearch()] },
		);
		const events = await collect(stream);
		expect(events.slice(0, 2)).toEqual([
			expect.objectContaining({ type: "tool-call", toolCallId: "ws_3" }),
			{
				type: "tool-result",
				index: 1,
				toolCallId: "ws_3",
				toolName: "web_search",
				output: { status: "failed" },
				isError: true,
			},
		]);
	});

	it("ignores the web search of extraBody on Anthropic", async () => {
		const tools = [{ type: "web_search_20250305", name: "web_search" }];
		const { stream, calls } = start(anthropic, { extraBody: { tools } }, [
			{ kind: "stream", chunks: sseChunks(anthropicWebSearchStream) },
		]);
		const events = await collect(stream);
		expect(bodyOf(calls)).toMatchObject({ tools });
		expect(events.map((event) => event.type)).toEqual([
			"part-start",
			"delta",
			"delta",
			"part-end",
			"usage",
			"finish",
		]);
	});

	it("fails for a provider without the tool", async () => {
		const { stream, calls } = start(anthropic, {}, [], {
			tools: [webSearch()],
		});
		expect(await collect(stream)).toEqual([
			expect.objectContaining({ type: "error", code: "invalid_config" }),
		]);
		expect(calls).toHaveLength(0);
	});
});

describe("streamLlm compaction", () => {
	it.each([openai, chatgpt])(
		"asks for it above the threshold ($type)",
		async (provider) => {
			const send = async (settings: Partial<GenerationSettings>) => {
				const { stream, calls } = start(provider, settings, [
					{ kind: "stream", chunks: sseChunks(openaiResponsesStream) },
				]);
				await collect(stream);
				return bodyOf(calls);
			};
			const providerOptions = {
				openai: {
					contextManagement: [{ type: "compaction", compactThreshold: 1 }],
				},
			};
			const sent = (threshold: number) => [
				{ type: "compaction", compact_threshold: threshold },
			];
			expect(await send({ compactThreshold: 5000 })).toMatchObject({
				context_management: sent(5000),
			});
			expect(
				await send({ compactThreshold: 5000, providerOptions }),
			).toMatchObject({ context_management: sent(5000) });
			expect(await send({ providerOptions })).toMatchObject({
				context_management: sent(1),
			});
			expect(await send({})).not.toHaveProperty("context_management");
		},
	);

	it("changes nothing for Anthropic", async () => {
		const send = async (settings: Partial<GenerationSettings>) => {
			const { stream, calls } = start(anthropic, settings, [
				{ kind: "stream", chunks: sseChunks(anthropicTextStream) },
			]);
			await collect(stream);
			return calls[0]?.body;
		};
		expect(await send({ compactThreshold: 5000 })).toBe(await send({}));
	});

	it("returns the compactions in their order, with their final content", async () => {
		const { stream } = start(chatgpt, {}, [
			{
				kind: "stream",
				chunks: sseChunks(
					openaiOutputStream(
						{ compaction: openaiCompactionItem("cmp_1") },
						{ text: "Hello" },
						{ compaction: openaiCompactionItem("cmp_2") },
					),
				),
			},
		]);
		const compaction = (index: number, itemId: string) => ({
			type: "compaction",
			index,
			providerMetadata: {
				openai: {
					type: "compaction",
					itemId,
					encryptedContent: `enc-${itemId}`,
				},
			},
		});
		expect(await collect(stream)).toEqual([
			compaction(0, "cmp_1"),
			{ type: "part-start", index: 1, partType: "text" },
			{ type: "delta", index: 1, text: "Hello" },
			expect.objectContaining({ type: "part-end", index: 1 }),
			compaction(2, "cmp_2"),
			expect.objectContaining({ type: "usage" }),
			expect.objectContaining({ type: "finish", finishReason: "stop" }),
		]);
	});

	// The SDK itself fails a response whose compaction lacks the fields.
	it("ignores a compaction with an empty ID or content", async () => {
		const { stream } = start(chatgpt, {}, [
			{
				kind: "stream",
				chunks: sseChunks(
					openaiOutputStream(
						{ compaction: { id: "", encrypted_content: "enc" } },
						{ compaction: { id: "cmp_1", encrypted_content: "" } },
						{ text: "Hello" },
					),
				),
			},
		]);
		expect((await collect(stream)).map((event) => event.type)).toEqual([
			"part-start",
			"delta",
			"part-end",
			"usage",
			"finish",
		]);
	});
});
