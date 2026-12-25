import type { ContextTool, GenerationSettings, JsonObject } from "@caw/shared";
import { describe, expect, it } from "vitest";
import {
	anthropicTextStream,
	anthropicToolCallStream,
	anthropicWebSearchStream,
} from "./anthropic-fixtures.ts";
import {
	openaiCompactionItem,
	openaiCompatibleStream,
	openaiFailedWebSearchStream,
	openaiOutputStream,
	openaiResponsesStream,
	openaiToolCallStream,
	openaiWebSearchStream,
	openaiWebSearchText,
} from "./openai-fixtures.ts";
import {
	anthropic,
	bodyHash,
	bodyOf,
	chatgpt,
	collect,
	loadBlobs,
	openai,
	sseChunks,
	start,
	toolConversation,
	webFetch,
} from "./test-helpers.ts";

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
