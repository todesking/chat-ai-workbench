import type { GenerationSettings, JsonObject } from "@caw/shared";
import { describe, expect, it } from "vitest";
import { anthropicTextStream } from "./anthropic-fixtures.ts";
import {
	openaiReasoningToolCallStream,
	openaiResponsesStream,
} from "./openai-fixtures.ts";
import {
	anthropic,
	bodyOf,
	chatgpt,
	collect,
	loadBlobs,
	openai,
	type SseEvent,
	type StartOptions,
	sseChunks,
	start,
	toolConversation,
	userHi,
	webFetch,
} from "./test-helpers.ts";
import type { LlmMessage, ResolvedProvider } from "./types.ts";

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
