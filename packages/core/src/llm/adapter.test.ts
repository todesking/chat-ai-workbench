import type { GenerationParams } from "@caw/shared";
import type { LanguageModelCallOptions } from "ai";
import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { streamLlm } from "./adapter.ts";
import {
	anthropicTextStream,
	anthropicThinkingStream,
} from "./anthropic-fixtures.ts";
import {
	openaiCompatibleStream,
	openaiResponsesStream,
} from "./openai-fixtures.ts";
import {
	anthropic,
	bodyOf,
	collect,
	mockFetch,
	openai,
	type SseEvent,
	sseChunks,
	start,
	userHi,
} from "./test-helpers.ts";
import type { ResolvedProvider } from "./types.ts";

const rateLimitBody = JSON.stringify({
	type: "error",
	error: { type: "rate_limit_error", message: "Rate limited" },
});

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
