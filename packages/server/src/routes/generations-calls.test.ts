import {
	addMessage,
	appendResponseChunks,
	createConversation,
	createProject,
	createTextProjectDocument,
	createToolRegistry,
	defineTool,
	putBlob,
	saveRequestBody,
	saveTestLlmCall,
	saveTestToolRuns,
	settle,
	TITLE_REQUEST,
	updateGeneration,
} from "@caw/core/testing";
import {
	GenerationSchema,
	LlmCallRawSchema,
	LlmCallTokensSchema,
	type MessageContent,
	PostMessagesResultSchema,
	ResolvedModelContextSchema,
	type ResponseChunk,
} from "@caw/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as z from "zod";
import {
	createTestContext,
	expectError,
	expectJson,
	type TestContext,
} from "../test-helpers.ts";
import { addGeneration, send, text } from "./test-helpers.ts";

let t: TestContext;
let conversationId: string;

beforeEach(() => {
	t = createTestContext();
	conversationId = createConversation(t.db, { title: "Chat" }).id;
});

afterEach(async () => {
	await t.close();
});

describe("GET /api/generations/:id/calls/:call/raw", () => {
	function getRaw(id: string, call: number | string) {
		return t.request(`/api/generations/${id}/calls/${call}/raw`);
	}

	function saveRaw(
		id: string,
		call: number,
		requestBody: string,
		attempts: { startedAt: number; chunks: ResponseChunk[] }[],
	) {
		saveTestLlmCall(t.db, id, call, {
			startedAt: attempts[0]?.startedAt ?? 0,
			attempts: attempts.map(({ startedAt }) => ({ startedAt })),
		});
		saveRequestBody(t.db, id, { call, requestBody });
		attempts.forEach(({ chunks }, attempt) => {
			appendResponseChunks(t.db, id, { call, attempt, seq: 0, chunks });
		});
	}

	it("returns the request body and response chunks", async () => {
		const { generationId, stream } = await send(t, conversationId);
		stream.text("hello");
		stream.finish();
		await t.runner.idle();
		const raw = await expectJson(
			getRaw(generationId, 0),
			200,
			LlmCallRawSchema,
		);
		expect(raw.generationId).toBe(generationId);
		expect(raw.call).toBe(0);
		expect(raw.requestBody).toBe('{"mock":true}');
		expect(raw.attempts).toHaveLength(1);
		expect(raw.attempts[0]?.startedAt).toBe(0);
		expect(raw.attempts[0]?.responseChunks[0]).toEqual({
			t: 0,
			data: expect.stringContaining("part-start"),
		});
	});

	it("returns the chunks of each attempt of a retried call", async () => {
		const { generationId, stream } = await send(t, conversationId);
		stream.rawData.attempts = [
			{
				startedAt: 0,
				finishedAt: 3,
				status: 503,
				error: 'HTTP 503: "busy"',
				responseChunks: [{ t: 2, data: "busy" }],
			},
			{ startedAt: 10, finishedAt: 11, status: 200 },
		];
		stream.text("hello");
		stream.finish();
		await t.runner.idle();

		const raw = await expectJson(
			getRaw(generationId, 0),
			200,
			LlmCallRawSchema,
		);
		expect(raw.attempts).toEqual([
			{ startedAt: 0, responseChunks: [{ t: 2, data: "busy" }] },
			{ startedAt: 10, responseChunks: stream.rawData.responseChunks },
		]);
		const generation = await expectJson(
			t.request(`/api/generations/${generationId}`),
			200,
			GenerationSchema,
		);
		expect(generation.llmCalls[0]?.attempts).toEqual([
			{ startedAt: 0, finishedAt: 3, status: 503, error: 'HTTP 503: "busy"' },
			{ startedAt: 10, finishedAt: 11, status: 200 },
		]);
	});

	it("returns the raw data of the requested call", async () => {
		const id = addGeneration(t, conversationId, { status: "complete" });
		saveRaw(id, 0, "first", [{ startedAt: 1, chunks: [{ t: 0, data: "x" }] }]);
		saveRaw(id, 1, "second", [{ startedAt: 5, chunks: [{ t: 0, data: "y" }] }]);
		expect(await expectJson(getRaw(id, 1), 200, LlmCallRawSchema)).toEqual({
			generationId: id,
			call: 1,
			requestBody: "second",
			attempts: [{ startedAt: 5, responseChunks: [{ t: 0, data: "y" }] }],
		});
		expect(await expectJson(getRaw(id, 0), 200, LlmCallRawSchema)).toEqual({
			generationId: id,
			call: 0,
			requestBody: "first",
			attempts: [{ startedAt: 1, responseChunks: [{ t: 0, data: "x" }] }],
		});
	});

	it("returns 404 for calls that do not exist", async () => {
		const id = addGeneration(t, conversationId, { status: "complete" });
		saveRaw(id, 0, "first", []);
		await expectError(getRaw(id, 1), 404, "not_found");
		const withoutCalls = addGeneration(t, conversationId, { status: "error" });
		// Tool runs of the prefetch make no LLM call.
		saveTestToolRuns(t.db, withoutCalls, [
			{ call: null, toolCallId: "app_1", toolName: "web_fetch", startedAt: 0 },
		]);
		for (const call of [0, 1]) {
			await expectError(getRaw(withoutCalls, call), 404, "not_found");
		}
		await expectError(getRaw("missing", 0), 404, "not_found");
	});

	it("returns empty raw data for a started call not recorded yet", async () => {
		const id = addGeneration(t, conversationId, {});
		saveTestLlmCall(t.db, id, 0, { startedAt: 1 });
		expect(await expectJson(getRaw(id, 0), 200, LlmCallRawSchema)).toEqual({
			generationId: id,
			call: 0,
			requestBody: null,
			attempts: [],
		});
	});

	it("rejects invalid calls", async () => {
		const id = addGeneration(t, conversationId, { status: "complete" });
		for (const call of ["-1", "1.5", "x"]) {
			await expectError(getRaw(id, call), 400, "validation_error");
		}
	});
});

describe("GET /api/generations/:id/calls/:call/context", () => {
	function getContext(id: string, call: number | string) {
		return t.request(`/api/generations/${id}/calls/${call}/context`);
	}

	it("resolves the context of a reply in a project", async () => {
		const projectId = createProject(t.db, {
			name: "Research",
			instructions: "Cite the documents.",
		}).id;
		const notes = createTextProjectDocument(t.db, {
			projectId,
			name: "Notes",
			text: "alpha",
			mediaType: "text/plain",
		});
		conversationId = createConversation(t.db, {
			title: "In project",
			projectId,
		}).id;
		const { user, generationId, stream } = await send(
			t,
			conversationId,
			"question",
		);
		stream.text("answer");
		stream.finish();
		await t.runner.idle();

		const context = await expectJson(
			getContext(generationId, 0),
			200,
			ResolvedModelContextSchema,
		);
		expect(context.system).toEqual([
			{ source: "settings", text: "Be brief" },
			{
				source: "project_name",
				text: "<project_name>\nResearch\n</project_name>",
			},
			{
				source: "project_instructions",
				text: expect.stringContaining("Cite the documents."),
			},
			{
				source: "project_documents",
				text: expect.stringContaining(
					`- ${notes.id}: Notes (text/plain, 5 chars)`,
				),
			},
			{ source: "citations", text: expect.stringContaining("<citations>") },
		]);
		expect(context.tools.map((tool) => tool.name)).toEqual([
			"search_project_documents",
			"read_project_document",
		]);
		expect(context.toolChoice).toBe("auto");
		expect(context.messages).toEqual([
			{
				role: "user",
				messageId: user.id,
				parts: [
					{
						ref: { message: user.id, part: 0 },
						part: { type: "text", text: "question" },
					},
				],
			},
		]);
	});

	it("resolves the context of a title generation", async () => {
		const { user, assistant, stream } = await send(
			t,
			conversationId,
			"question",
		);
		stream.emit(
			{ type: "part-start", index: 0, partType: "reasoning" },
			{ type: "delta", index: 0, text: "thinking" },
			{ type: "part-end", index: 0 },
		);
		stream.text("answer");
		stream.finish();
		await t.runner.idle();
		const title = await expectJson(
			t.request(`/api/conversations/${conversationId}/title-generations`, {
				method: "POST",
			}),
			202,
			GenerationSchema,
		);
		await t.runner.idle();

		const context = await expectJson(
			getContext(title.id, 0),
			200,
			ResolvedModelContextSchema,
		);
		expect(context.tools).toEqual([]);
		expect(context).not.toHaveProperty("toolChoice");
		expect(context.messages).toEqual([
			{
				role: "user",
				messageId: user.id,
				parts: [
					{
						ref: { message: user.id, part: 0 },
						part: { type: "text", text: "question" },
					},
				],
			},
			{
				role: "assistant",
				messageId: assistant.id,
				parts: [
					{
						ref: { message: assistant.id, part: 0 },
						treatment: { type: "omitted" },
						part: { type: "reasoning", text: "thinking" },
					},
					{
						ref: { message: assistant.id, part: 1 },
						part: { type: "text", text: "answer" },
					},
				],
			},
			{
				role: "user",
				messageId: null,
				parts: [
					{
						ref: { inline: { type: "text", text: TITLE_REQUEST } },
						part: { type: "text", text: TITLE_REQUEST },
					},
				],
			},
		]);
	});

	it("resolves the generation's output parts while it runs", async () => {
		await t.close();
		const echo = defineTool({
			name: "echo",
			description: "Echoes the text.",
			inputSchema: z.strictObject({ text: z.string() }),
			optionsSchema: z.strictObject({}),
			async execute(input) {
				return { output: { echoed: input.text } };
			},
		});
		t = createTestContext({ tools: createToolRegistry([echo]) });
		conversationId = createConversation(t.db, { title: "Chat" }).id;
		vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
		try {
			const posted = await expectJson(
				t.json("POST", `/api/conversations/${conversationId}/messages`, {
					parentId: null,
					message: { role: "user", content: text("hi") },
					generate: { patch: { tools: { echo: {} } } },
				}),
				201,
				PostMessagesResultSchema,
			);
			const id = posted.generation?.id ?? "";
			const first = await t.nextStream();
			first.toolCall("call_1", "echo", { text: "x" });
			first.finish("tool-calls");
			const second = await t.nextStream();
			second.text("partial");
			await settle();
			// The second call and the content are saved by the next flush.
			vi.advanceTimersByTime(1000);

			const context = await expectJson(
				getContext(id, 1),
				200,
				ResolvedModelContextSchema,
			);
			expect(context.tools.map((tool) => tool.name)).toEqual(["echo"]);
			expect(context.messages.at(-1)).toEqual({
				role: "assistant",
				messageId: null,
				parts: [
					{
						ref: { output: 0 },
						part: {
							type: "tool-call",
							toolCallId: "call_1",
							toolName: "echo",
							input: { text: "x" },
						},
					},
					{
						ref: { output: 1 },
						part: {
							type: "tool-result",
							toolCallId: "call_1",
							toolName: "echo",
							isError: false,
							output: { echoed: "x" },
						},
					},
				],
			});
			second.finish();
			await t.runner.idle();
		} finally {
			vi.useRealTimers();
		}
	});

	it("gives null for the parts that are not found", async () => {
		const id = addGeneration(t, conversationId, { status: "complete" });
		updateGeneration(t.db, id, { output: text("out") });
		saveTestLlmCall(t.db, id, 0, {
			startedAt: 0,
			context: {
				system: [{ source: "settings", text: "Be brief" }],
				tools: [],
				messages: [
					{ role: "user", parts: [{ ref: { message: "gone", part: 0 } }] },
					{
						role: "assistant",
						parts: [{ ref: { output: 0 } }, { ref: { output: 1 } }],
					},
				],
			},
		});
		const context = await expectJson(
			getContext(id, 0),
			200,
			ResolvedModelContextSchema,
		);
		expect(context.messages).toEqual([
			{
				role: "user",
				messageId: "gone",
				parts: [{ ref: { message: "gone", part: 0 }, part: null }],
			},
			{
				role: "assistant",
				messageId: null,
				parts: [
					{ ref: { output: 0 }, part: { type: "text", text: "out" } },
					{ ref: { output: 1 }, part: null },
				],
			},
		]);
	});

	it("returns 404 for generations and calls that do not exist", async () => {
		await expectError(getContext("missing", 0), 404, "not_found");
		const id = addGeneration(t, conversationId, { status: "error" });
		await expectError(getContext(id, 0), 404, "not_found");
		saveTestLlmCall(t.db, id, 0, { startedAt: 0 });
		await expectJson(getContext(id, 0), 200, ResolvedModelContextSchema);
		await expectError(getContext(id, 1), 404, "not_found");
		await expectError(getContext(id, "x"), 400, "validation_error");
	});
});

describe("GET /api/generations/:id/calls/:call/tokens", () => {
	function getTokens(id: string, call: number | string) {
		return t.request(`/api/generations/${id}/calls/${call}/tokens`);
	}

	function total(estimates: readonly ({ tokens: number } | null)[]) {
		return estimates.reduce((sum, item) => sum + (item?.tokens ?? 0), 0);
	}

	it("splits the reported tokens of a call over its elements", async () => {
		const { generationId, stream } = await send(t, conversationId, "question");
		stream.text("answer");
		stream.finish("stop", {
			inputTokens: 40,
			outputTokens: 9,
			cachedInputTokens: 30,
		});
		await t.runner.idle();

		const tokens = await expectJson(
			getTokens(generationId, 0),
			200,
			LlmCallTokensSchema,
		);
		const { input, output } = tokens;
		expect(input.scaled).toBe(true);
		expect(input.unattributed).toBe(0);
		expect(input.tools).toEqual([]);
		expect(input.system).toHaveLength(1);
		expect(input.messages).toHaveLength(1);
		const parts = input.messages[0]?.parts ?? [];
		expect(parts).toHaveLength(1);
		expect(total([...input.system, ...parts])).toBe(40);
		// The cached tokens are filled from the system prompt on.
		const [system] = input.system;
		expect(system?.cachedTokens).toBe(Math.min(30, system?.tokens ?? 0));
		expect(
			[...input.system, ...parts].reduce(
				(sum, item) => sum + (item?.cachedTokens ?? 0),
				0,
			),
		).toBe(30);
		expect(output).toEqual({
			scaled: true,
			unattributed: 0,
			start: 0,
			parts: [9],
		});
	});

	it("counts the body of a tool result from its blob", async () => {
		const user = addMessage(t.db, {
			conversationId,
			parentId: null,
			role: "user",
			content: text("question"),
		});
		const body = putBlob(t.db, {
			data: new TextEncoder().encode("lorem ipsum ".repeat(300)),
			mediaType: "text/markdown",
		});
		const id = addGeneration(t, conversationId, { status: "complete" });
		const output: MessageContent = [
			{
				type: "tool-call",
				toolCallId: "call_1",
				toolName: "web_fetch",
				input: { url: "https://example.com" },
			},
			{
				type: "tool-result",
				toolCallId: "call_1",
				toolName: "web_fetch",
				isError: false,
				output: { title: "Example" },
				body: { blobHash: body, mediaType: "text/markdown" },
			},
			{ type: "text", text: "answer" },
		];
		updateGeneration(t.db, id, { output });
		const userParts = [{ ref: { message: user.id, part: 0 } }];
		saveTestLlmCall(t.db, id, 0, {
			startedAt: 0,
			outputEnd: 2,
			context: {
				system: [],
				tools: [],
				messages: [{ role: "user", parts: userParts }],
			},
		});
		saveTestLlmCall(t.db, id, 1, {
			startedAt: 1,
			outputStart: 2,
			outputEnd: 3,
			context: {
				system: [],
				tools: [],
				messages: [
					{ role: "user", parts: userParts },
					{
						role: "assistant",
						parts: [{ ref: { output: 0 } }, { ref: { output: 1 } }],
					},
				],
			},
		});

		const first = await expectJson(getTokens(id, 0), 200, LlmCallTokensSchema);
		// Without a reported usage, the tokenizer's counts; the tool result is
		// the next call's input.
		expect(first.output?.scaled).toBe(false);
		expect(first.output?.start).toBe(0);
		expect(first.output?.parts).toEqual([expect.any(Number), null]);

		const second = await expectJson(getTokens(id, 1), 200, LlmCallTokensSchema);
		expect(second.input.scaled).toBe(false);
		expect(second.input.unattributed).toBeNull();
		const [call, result] = second.input.messages[1]?.parts ?? [];
		expect(call?.tokens).toBeGreaterThan(0);
		// About two tokens per repetition of the body, beside the output JSON.
		expect(result?.tokens).toBeGreaterThan(500);
		expect(second.output).toEqual({
			scaled: false,
			unattributed: null,
			start: 2,
			parts: [1],
		});
	});

	it("returns a null output while the call runs", async () => {
		const id = addGeneration(t, conversationId, { status: "running" });
		saveTestLlmCall(t.db, id, 0, { startedAt: 0 });
		expect(
			await expectJson(getTokens(id, 0), 200, LlmCallTokensSchema),
		).toEqual({
			input: {
				scaled: false,
				unattributed: null,
				system: [],
				tools: [],
				messages: [],
			},
			output: null,
		});
	});

	it("returns 404 for generations and calls that do not exist", async () => {
		await expectError(getTokens("missing", 0), 404, "not_found");
		const id = addGeneration(t, conversationId, { status: "error" });
		await expectError(getTokens(id, 0), 404, "not_found");
		saveTestLlmCall(t.db, id, 0, { startedAt: 0 });
		await expectJson(getTokens(id, 0), 200, LlmCallTokensSchema);
		await expectError(getTokens(id, 1), 404, "not_found");
		await expectError(getTokens(id, "x"), 400, "validation_error");
	});
});
