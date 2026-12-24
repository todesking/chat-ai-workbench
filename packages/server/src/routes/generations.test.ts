import {
	addMessage,
	appendResponseChunks,
	type CreateGenerationInput,
	createConversation,
	createGeneration,
	createProject,
	createTextProjectDocument,
	createToolRegistry,
	defineTool,
	getMessage,
	getMessageByGenerationId,
	putBlob,
	saveRequestBody,
	softDeleteConversation,
	TITLE_REQUEST,
	updateGeneration,
} from "@caw/core";
import {
	saveTestLlmCall,
	saveTestToolRuns,
	settle,
	withStatus,
} from "@caw/core/testing";
import {
	GenerationEventSchema,
	GenerationPageSchema,
	GenerationSchema,
	type GenerationToolRun,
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
	parseSse,
	type TestContext,
} from "../test-helpers.ts";

let t: TestContext;
let conversationId: string;

beforeEach(() => {
	t = createTestContext();
	conversationId = createConversation(t.db, { title: "Chat" }).id;
});

afterEach(async () => {
	await t.close();
});

function text(value: string) {
	return [{ type: "text" as const, text: value }];
}

async function send(userText = "hi", parentId: string | null = null) {
	const result = await expectJson(
		t.json("POST", `/api/conversations/${conversationId}/messages`, {
			parentId,
			message: { role: "user", content: text(userText) },
			generate: {},
		}),
		201,
		PostMessagesResultSchema,
	);
	const stream = await t.nextStream();
	const [user, assistant] = result.messages;
	if (!user || !assistant || !result.generation) throw new Error("no reply");
	return { user, assistant, generationId: result.generation.id, stream };
}

function subscribe(generationId: string, lastEventId?: string) {
	return t.request(`/api/generations/${generationId}/events`, {
		headers: lastEventId === undefined ? {} : { "Last-Event-ID": lastEventId },
	});
}

async function readEvents(response: Response | Promise<Response>) {
	const res = await response;
	expect(res.status).toBe(200);
	expect(res.headers.get("content-type")).toMatch(/^text\/event-stream/);
	return parseSse(await res.text()).map((event) => {
		const json = JSON.parse(event.data);
		expect(GenerationEventSchema.safeParse(json).error).toBeUndefined();
		return { ...event, json };
	});
}

function addGeneration(
	input: Partial<CreateGenerationInput> & { provider?: string; model?: string },
) {
	const { provider = "mock", model = "model-1", ...rest } = input;
	return createGeneration(t.db, {
		conversationId,
		purpose: "reply",
		settings: { provider, model },
		providerSnapshot: { type: "openai" },
		inputMessageIds: [],
		...rest,
	}).id;
}

function listPage(query: Record<string, string> = {}) {
	const params = new URLSearchParams(query);
	return expectJson(
		t.request(`/api/generations?${params}`),
		200,
		GenerationPageSchema,
	);
}

async function listIds(query: Record<string, string> = {}) {
	return (await listPage(query)).items.map((g) => g.id);
}

describe("GET /api/generations", () => {
	it("lists newest first and pages across equal start times without gaps", async () => {
		const created = [100, 200, 200, 200, 300, 300, 400].map((now) =>
			addGeneration({ now }),
		);
		const expected = [...created].sort().reverse();
		expect(await listIds()).toEqual(expected);

		for (const limit of ["1", "2", "3"]) {
			const seen: string[] = [];
			let cursor: string | null = null;
			do {
				const page: Awaited<ReturnType<typeof listPage>> = await listPage({
					limit,
					...(cursor === null ? {} : { cursor }),
				});
				expect(page.items.length).toBeLessThanOrEqual(Number(limit));
				seen.push(...page.items.map((g) => g.id));
				cursor = page.nextCursor;
			} while (cursor !== null);
			expect(seen).toEqual(expected);
		}
		expect((await listPage({ limit: "7" })).nextCursor).toBeNull();
	});

	it("rejects invalid cursors and query parameters", async () => {
		await expectError(
			t.request("/api/generations?cursor=garbage"),
			400,
			"invalid_cursor",
		);
		for (const query of [
			"limit=0",
			"limit=201",
			"purpose=chat",
			"status=done",
			"includeDeleted=yes",
		]) {
			const error = await expectError(
				t.request(`/api/generations?${query}`),
				400,
				"validation_error",
			);
			expect(error.details?.target).toBe("query");
		}
	});

	it("accepts a cursor only with the filters it was returned for", async () => {
		const created = [1, 2, 3].map((now) => addGeneration({ now }));
		const filters: Record<string, string> = {
			conversationId,
			purpose: "reply",
			status: "running",
			provider: "mock",
			model: "model-1",
			includeDeleted: "true",
		};
		const request = (query: Record<string, string>) =>
			t.request(`/api/generations?${new URLSearchParams(query)}`);
		const combinations = [
			{},
			filters,
			...Object.entries(filters).map(([key, value]) => ({ [key]: value })),
		];
		for (const filter of combinations) {
			const { nextCursor } = await listPage({ ...filter, limit: "1" });
			const cursor = nextCursor ?? "";
			expect(await listIds({ ...filter, limit: "2", cursor })).toEqual([
				created[1],
				created[0],
			]);
			for (const other of combinations.filter((c) => c !== filter)) {
				await expectError(request({ ...other, cursor }), 400, "invalid_cursor");
			}
		}
		const { nextCursor } = await listPage({ limit: "1", model: "model-1" });
		await expectError(
			request({ model: "model-2", cursor: nextCursor ?? "" }),
			400,
			"invalid_cursor",
		);
	});

	it("filters by each field and combines filters with AND", async () => {
		const other = createConversation(t.db, { title: "Other" }).id;
		const reply = addGeneration({ now: 1 });
		const title = addGeneration({ now: 2, purpose: "title" });
		const failed = addGeneration({ now: 3, status: "error" });
		const remote = addGeneration({ now: 4, provider: "remote" });
		const model2 = addGeneration({ now: 5, model: "model-2" });
		const elsewhere = addGeneration({ now: 6, conversationId: other });
		const both = addGeneration({
			now: 7,
			provider: "remote",
			model: "model-2",
		});

		expect(await listIds({ conversationId: other })).toEqual([elsewhere]);
		expect(await listIds({ purpose: "title" })).toEqual([title]);
		expect(await listIds({ status: "error" })).toEqual([failed]);
		expect(await listIds({ provider: "remote" })).toEqual([both, remote]);
		expect(await listIds({ model: "model-2" })).toEqual([both, model2]);
		expect(await listIds({ provider: "remote", model: "model-2" })).toEqual([
			both,
		]);
		expect(
			await listIds({ conversationId, purpose: "reply", status: "running" }),
		).toEqual([both, model2, remote, reply]);
		expect(await listIds({ conversationId: other, purpose: "title" })).toEqual(
			[],
		);
		expect(await listIds({ model: "model" })).toEqual([]);
	});

	it("leaves out conversations in the trash unless asked", async () => {
		const trashed = createConversation(t.db, { title: "Old" }).id;
		const kept = addGeneration({ now: 1 });
		const gone = addGeneration({ now: 2, conversationId: trashed });
		softDeleteConversation(t.db, trashed);

		expect(await listIds()).toEqual([kept]);
		expect(await listIds({ includeDeleted: "false" })).toEqual([kept]);
		expect(await listIds({ includeDeleted: "true" })).toEqual([gone, kept]);
		const page = await listPage({ conversationId: trashed });
		expect(page.items.map((g) => g.id)).toEqual([gone]);
		expect(page.items[0]).toMatchObject({
			conversationTitle: "Old",
			conversationDeleted: true,
		});
	});

	it("returns the summary of replies, retries, errors and title generations", async () => {
		conversationId = createConversation(t.db).id;
		const { assistant, generationId, stream } = await send();
		stream.rawData.attempts = [
			{ startedAt: 0, finishedAt: 1, status: 503, error: "busy" },
			{ startedAt: 2, finishedAt: 3, status: 200 },
		];
		stream.text("hello");
		stream.finish("stop", { inputTokens: 5, outputTokens: 6 });
		await t.runner.idle();
		const failed = addGeneration({ now: 1, status: "error" });
		updateGeneration(t.db, failed, {
			error: { code: "network", message: "offline" },
			finishedAt: 2,
		});

		const { items } = await listPage({ conversationId });
		expect(items).toHaveLength(3);
		const [title, reply, early] = items;
		expect(title).toMatchObject({
			conversationId,
			conversationTitle: "Generated title",
			conversationDeleted: false,
			purpose: "title",
			status: "complete",
			attemptCount: 1,
			messageId: null,
			outputPreview: "Generated title",
		});
		expect(reply).toEqual({
			id: generationId,
			conversationId,
			conversationTitle: "Generated title",
			conversationDeleted: false,
			purpose: "reply",
			presetId: "preset-1",
			provider: "mock",
			model: "model-1",
			status: "complete",
			usage: { inputTokens: 5, outputTokens: 6 },
			finishReason: "stop",
			error: null,
			attemptCount: 2,
			startedAt: expect.any(Number),
			finishedAt: expect.any(Number),
			messageId: assistant.id,
			outputPreview: "hello",
		});
		expect(early).toEqual({
			id: failed,
			conversationId,
			conversationTitle: "Generated title",
			conversationDeleted: false,
			purpose: "reply",
			presetId: null,
			provider: "mock",
			model: "model-1",
			status: "error",
			usage: null,
			finishReason: null,
			error: { code: "network", message: "offline" },
			attemptCount: 0,
			startedAt: 1,
			finishedAt: 2,
			messageId: null,
			outputPreview: null,
		});
		for (const item of items) {
			expect(item).not.toHaveProperty("settings");
			expect(item).not.toHaveProperty("attempts");
			expect(item).not.toHaveProperty("output");
		}
	});

	it("previews the output text joined, collapsed and cut to 200 characters", async () => {
		const withOutput = (now: number, output: MessageContent | null) => {
			const id = addGeneration({ now, status: "complete" });
			updateGeneration(t.db, id, { output });
			return id;
		};
		const joined = withOutput(1, [
			{ type: "reasoning", text: "hidden thoughts" },
			{ type: "text", text: "  Hello,\n\n  world " },
			{ type: "file", blobHash: "a".repeat(64), mediaType: "image/png" },
			{ type: "text", text: "\tand\t\tmore\n" },
		]);
		const exact = withOutput(2, text("x".repeat(200)));
		const long = withOutput(3, text(`${"y".repeat(199)}🙂🙂 tail`));
		const reasoningOnly = withOutput(4, [
			{ type: "reasoning", text: "only thinking" },
		]);
		const blank = withOutput(5, text(" \n\t "));
		const empty = withOutput(6, []);
		const unrecorded = withOutput(7, null);

		const { items } = await listPage({ conversationId });
		const previews = new Map(items.map((g) => [g.id, g.outputPreview]));
		expect(previews.get(joined)).toBe("Hello, world and more");
		expect(previews.get(exact)).toBe("x".repeat(200));
		expect(previews.get(long)).toBe(`${"y".repeat(199)}🙂…`);
		expect(previews.get(reasoningOnly)).toBeNull();
		expect(previews.get(blank)).toBeNull();
		expect(previews.get(empty)).toBeNull();
		expect(previews.get(unrecorded)).toBeNull();
	});
});

describe("GET /api/generations/:id", () => {
	it("returns the snapshot of a finished generation", async () => {
		const { user, assistant, generationId, stream } = await send();
		stream.text("hello");
		stream.finish("stop", { inputTokens: 5, outputTokens: 6 });
		await t.runner.idle();

		const generation = await expectJson(
			t.request(`/api/generations/${generationId}`),
			200,
			GenerationSchema,
		);
		expect(generation).toMatchObject({
			id: generationId,
			conversationId,
			purpose: "reply",
			presetId: "preset-1",
			provider: "mock",
			model: "model-1",
			settings: { provider: "mock", model: "model-1", system: "Be brief" },
			providerSnapshot: {
				type: "openai-compatible",
				baseURL: "http://llm.test/v1",
			},
			inputMessageIds: [user.id],
			status: "complete",
			usage: { inputTokens: 5, outputTokens: 6 },
			finishReason: "stop",
			error: null,
			llmCalls: [
				{
					call: 0,
					startedAt: expect.any(Number),
					finishedAt: expect.any(Number),
					attempts: [{ startedAt: 0, finishedAt: 1, status: 200 }],
					usage: { inputTokens: 5, outputTokens: 6 },
					finishReason: "stop",
					outputStart: 0,
					outputEnd: 1,
				},
			],
			toolRuns: [],
			finishedAt: expect.any(Number),
			messageId: assistant.id,
			output: text("hello"),
		});
		const res = await t.request(`/api/generations/${generationId}`);
		const body = await res.json();
		expect(body).not.toHaveProperty("attempts");
		// The contexts are served on their own.
		expect(body.llmCalls[0]).not.toHaveProperty("context");
	});

	it("returns the project context of a reply in a project", async () => {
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
		const { generationId, stream } = await send();
		stream.text("hello");
		stream.finish();
		await t.runner.idle();

		const generation = await expectJson(
			t.request(`/api/generations/${generationId}`),
			200,
			GenerationSchema,
		);
		expect(generation.projectContext).toEqual({
			projectId,
			name: "Research",
			instructions: "Cite the documents.",
			documents: [
				{ id: notes.id, name: "Notes", mediaType: "text/plain", chars: 5 },
			],
			tools: ["search_project_documents", "read_project_document"],
		});
	});

	it("returns a null project context outside projects", async () => {
		const { generationId, stream } = await send();
		stream.finish();
		await t.runner.idle();
		const generation = await expectJson(
			t.request(`/api/generations/${generationId}`),
			200,
			GenerationSchema,
		);
		expect(generation.projectContext).toBeNull();
	});

	it("returns the provider's usage of each LLM call apart from the token counts", async () => {
		const { generationId, stream } = await send();
		const providerUsage = {
			prompt_tokens: 5,
			completion_tokens: 6,
			prompt_tokens_details: { cached_tokens: 2 },
		};
		stream.text("hello");
		stream.finish(
			"stop",
			{ inputTokens: 5, outputTokens: 6, cachedInputTokens: 2 },
			providerUsage,
		);
		await t.runner.idle();

		const generation = await expectJson(
			t.request(`/api/generations/${generationId}`),
			200,
			GenerationSchema,
		);
		expect(generation.llmCalls).toEqual([
			expect.objectContaining({
				usage: { inputTokens: 5, outputTokens: 6, cachedInputTokens: 2 },
				providerUsage,
			}),
		]);
		expect(Object.keys(generation.llmCalls[0]?.usage ?? {}).sort()).toEqual([
			"cachedInputTokens",
			"inputTokens",
			"outputTokens",
		]);
		expect(generation.usage).toEqual({
			inputTokens: 5,
			outputTokens: 6,
			cachedInputTokens: 2,
		});
	});

	it("returns a null output while running and for unrecorded generations", async () => {
		const { generationId, stream } = await send();
		stream.text("partial");
		await settle();
		const running = await expectJson(
			t.request(`/api/generations/${generationId}`),
			200,
			GenerationSchema,
		);
		expect(running).toMatchObject({ status: "running", output: null });
		stream.finish();
		await t.runner.idle();

		const old = addGeneration({ status: "complete" });
		updateGeneration(t.db, old, { finishedAt: 1 });
		const unrecorded = await expectJson(
			t.request(`/api/generations/${old}`),
			200,
			GenerationSchema,
		);
		expect(unrecorded).toMatchObject({ status: "complete", output: null });
	});

	it("returns the reasoning and text parts of the output", async () => {
		const id = addGeneration({ status: "complete" });
		const output: MessageContent = [
			{ type: "reasoning", text: "think", providerMetadata: { a: { b: 1 } } },
			{ type: "text", text: "answer" },
		];
		updateGeneration(t.db, id, { output });
		const generation = await expectJson(
			t.request(`/api/generations/${id}`),
			200,
			GenerationSchema,
		);
		expect(generation.output).toEqual(output);
	});

	it("returns the tool parts of the output", async () => {
		const id = addGeneration({ status: "complete" });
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
				body: { blobHash: "a".repeat(64), mediaType: "text/markdown" },
			},
			{ type: "text", text: "answer" },
		];
		updateGeneration(t.db, id, { output });
		const generation = await expectJson(
			t.request(`/api/generations/${id}`),
			200,
			GenerationSchema,
		);
		expect(generation.output).toEqual(output);
	});

	it("returns the tool runs of the prefetch without an LLM call", async () => {
		await t.close();
		const webFetch = defineTool({
			name: "web_fetch",
			description: "Fetches a page.",
			inputSchema: z.strictObject({ url: z.string() }),
			optionsSchema: z.strictObject({}),
			async execute(input) {
				return { output: { url: input.url, text: "Page" } };
			},
		});
		t = createTestContext({ tools: createToolRegistry([webFetch]) });
		conversationId = createConversation(t.db, { title: "Chat" }).id;
		const posted = await expectJson(
			t.json("POST", `/api/conversations/${conversationId}/messages`, {
				parentId: null,
				message: { role: "user", content: text("Read https://a.example/") },
				generate: { patch: { prefetchUrls: { onError: "fail" } } },
			}),
			201,
			PostMessagesResultSchema,
		);
		const stream = await t.nextStream();
		stream.text("Done");
		stream.finish();
		await t.runner.idle();
		const id = posted.generation?.id ?? "";
		const generation = await expectJson(
			t.request(`/api/generations/${id}`),
			200,
			GenerationSchema,
		);
		expect(generation.settings.prefetchUrls).toEqual({ onError: "fail" });
		expect(generation.llmCalls).toEqual([
			expect.objectContaining({ call: 0, outputStart: 2, outputEnd: 3 }),
		]);
		expect(generation.toolRuns).toEqual([
			{
				call: null,
				toolCallId: expect.stringMatching(/^app_/),
				toolName: "web_fetch",
				callPart: 0,
				resultPart: 1,
				startedAt: expect.any(Number),
				finishedAt: expect.any(Number),
				isError: false,
			},
		]);
		expect(generation.toolRuns[0]?.finishedAt).toBeLessThanOrEqual(
			generation.llmCalls[0]?.startedAt ?? 0,
		);
		expect(generation.output?.[0]).toMatchObject({
			type: "tool-call",
			toolName: "web_fetch",
			input: { url: "https://a.example/" },
			origin: "app",
		});
		// Call 0 is the LLM call, after the prefetch.
		const raw = await expectJson(
			t.request(`/api/generations/${id}/calls/0/raw`),
			200,
			LlmCallRawSchema,
		);
		expect(raw.requestBody).toBe('{"mock":true}');
		await expectError(
			t.request(`/api/generations/${id}/calls/1/raw`),
			404,
			"not_found",
		);
	});

	it("returns no LLM calls nor tool runs until they are recorded", async () => {
		const generationId = addGeneration({ status: "complete" });
		const generation = await expectJson(
			t.request(`/api/generations/${generationId}`),
			200,
			GenerationSchema,
		);
		expect(generation.llmCalls).toEqual([]);
		expect(generation.toolRuns).toEqual([]);

		saveTestLlmCall(t.db, generationId, 0, {
			startedAt: 1,
			finishedAt: 2,
			attempts: [{ startedAt: 1, finishedAt: 2, status: 200 }],
			usage: { inputTokens: 3 },
			finishReason: "tool-calls",
			outputStart: 1,
			outputEnd: 2,
		});
		saveTestLlmCall(t.db, generationId, 1, {
			startedAt: 5,
			attempts: [{ startedAt: 5 }],
			outputStart: 3,
		});
		saveTestToolRuns(t.db, generationId, [
			{
				call: null,
				toolCallId: "app_1",
				toolName: "web_fetch",
				startedAt: 0,
				finishedAt: 1,
				isError: false,
				callPart: 0,
			},
			{
				call: 0,
				toolCallId: "call_1",
				toolName: "web_fetch",
				callPart: 1,
				resultPart: 2,
				startedAt: 2,
				finishedAt: 4,
				isError: false,
			},
			{ call: 1, toolCallId: "call_2", toolName: "web_fetch", startedAt: 6 },
		]);
		const recorded = await expectJson(
			t.request(`/api/generations/${generationId}`),
			200,
			GenerationSchema,
		);
		expect(recorded.llmCalls).toEqual([
			{
				call: 0,
				startedAt: 1,
				finishedAt: 2,
				attempts: [{ startedAt: 1, finishedAt: 2, status: 200 }],
				usage: { inputTokens: 3 },
				finishReason: "tool-calls",
				outputStart: 1,
				outputEnd: 2,
			},
			{
				call: 1,
				startedAt: 5,
				finishedAt: null,
				attempts: [{ startedAt: 5 }],
				usage: null,
				finishReason: null,
				outputStart: 3,
				outputEnd: null,
			},
		]);
		expect(recorded.toolRuns).toEqual([
			{
				call: null,
				toolCallId: "app_1",
				toolName: "web_fetch",
				callPart: 0,
				resultPart: null,
				startedAt: 0,
				finishedAt: 1,
				isError: false,
			},
			{
				call: 0,
				toolCallId: "call_1",
				toolName: "web_fetch",
				callPart: 1,
				resultPart: 2,
				startedAt: 2,
				finishedAt: 4,
				isError: false,
			},
			{
				call: 1,
				toolCallId: "call_2",
				toolName: "web_fetch",
				callPart: 2,
				resultPart: null,
				startedAt: 6,
				finishedAt: null,
				isError: null,
			},
		] satisfies GenerationToolRun[]);
	});

	it("returns the generation of the previous reply up the tree", async () => {
		async function replyUnder(
			parentId: string,
			aside?: { quote: string },
		): Promise<string> {
			const result = await expectJson(
				t.json("POST", `/api/conversations/${conversationId}/messages`, {
					parentId,
					message: { role: "user", content: text("more"), aside },
					generate: {},
				}),
				201,
				PostMessagesResultSchema,
			);
			const stream = await t.nextStream();
			stream.text("answer");
			stream.finish();
			await t.runner.idle();
			if (!result.generation) throw new Error("no reply");
			return result.generation.id;
		}
		async function previousOf(generationId: string) {
			const generation = await expectJson(
				t.request(`/api/generations/${generationId}`),
				200,
				GenerationSchema,
			);
			return generation.previousGenerationId;
		}
		function messageOf(generationId: string) {
			const id = getMessageByGenerationId(t.db, generationId)?.id;
			if (id === undefined) throw new Error("no message");
			return id;
		}

		const first = await send();
		first.stream.finish();
		await t.runner.idle();
		const second = await replyUnder(first.assistant.id);
		const user = addMessage(t.db, {
			conversationId,
			parentId: messageOf(second),
			role: "user",
			content: text("manual question"),
		});
		const manual = addMessage(t.db, {
			conversationId,
			parentId: user.id,
			role: "assistant",
			content: text("manual answer"),
		});
		const third = await replyUnder(manual.id);
		const asideReply = await replyUnder(first.assistant.id, {
			quote: "hi",
		});

		expect(await previousOf(first.generationId)).toBeNull();
		expect(await previousOf(second)).toBe(first.generationId);
		expect(await previousOf(third)).toBe(second);
		expect(await previousOf(asideReply)).toBe(first.generationId);
		expect(await previousOf(await replyUnder(messageOf(asideReply)))).toBe(
			asideReply,
		);

		const title = await expectJson(
			t.request(`/api/conversations/${conversationId}/title-generations`, {
				method: "POST",
			}),
			202,
			GenerationSchema,
		);
		expect(title.previousGenerationId).toBeNull();
		await t.runner.idle();
		expect(await previousOf(title.id)).toBeNull();
	});

	it("returns the generation of the previous version of the reply", async () => {
		async function generateUnder(
			parentId: string | null,
			message?: { role: "user"; content: MessageContent },
		): Promise<string> {
			const result = await expectJson(
				t.json("POST", `/api/conversations/${conversationId}/messages`, {
					parentId,
					message,
					generate: {},
				}),
				201,
				PostMessagesResultSchema,
			);
			const stream = await t.nextStream();
			stream.text("answer");
			stream.finish();
			await t.runner.idle();
			if (!result.generation) throw new Error("no reply");
			return result.generation.id;
		}
		async function previousVersionOf(generationId: string) {
			const generation = await expectJson(
				t.request(`/api/generations/${generationId}`),
				200,
				GenerationSchema,
			);
			return generation.previousVersionGenerationId;
		}

		const first = await send();
		first.stream.finish();
		await t.runner.idle();
		const second = await generateUnder(first.user.id);
		const third = await generateUnder(first.user.id);
		addMessage(t.db, {
			conversationId,
			parentId: first.user.id,
			role: "assistant",
			content: text("manual answer"),
		});
		const fourth = await generateUnder(first.user.id);
		const edited = await generateUnder(null, {
			role: "user",
			content: text("edited"),
		});
		const editedAgain = await generateUnder(
			getMessageByGenerationId(t.db, edited)?.parentId ?? "",
		);

		expect(await previousVersionOf(first.generationId)).toBeNull();
		expect(await previousVersionOf(second)).toBe(first.generationId);
		expect(await previousVersionOf(third)).toBe(second);
		expect(await previousVersionOf(fourth)).toBe(third);
		expect(await previousVersionOf(edited)).toBeNull();
		expect(await previousVersionOf(editedAgain)).toBe(edited);

		const title = await expectJson(
			t.request(`/api/conversations/${conversationId}/title-generations`, {
				method: "POST",
			}),
			202,
			GenerationSchema,
		);
		expect(title.previousVersionGenerationId).toBeNull();
		await t.runner.idle();
		expect(await previousVersionOf(title.id)).toBeNull();
	});

	it("returns 404 for unknown generations", async () => {
		await expectError(t.request("/api/generations/missing"), 404, "not_found");
		await expectError(
			t.request("/api/generations/missing/calls/0/raw"),
			404,
			"not_found",
		);
		await expectError(
			t.request("/api/generations/missing/events"),
			404,
			"not_found",
		);
		await expectError(
			t.json("POST", "/api/generations/missing/abort"),
			404,
			"not_found",
		);
	});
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
		const { generationId, stream } = await send();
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
		const { generationId, stream } = await send();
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
		const id = addGeneration({ status: "complete" });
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
		const id = addGeneration({ status: "complete" });
		saveRaw(id, 0, "first", []);
		await expectError(getRaw(id, 1), 404, "not_found");
		const withoutCalls = addGeneration({ status: "error" });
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
		const id = addGeneration({});
		saveTestLlmCall(t.db, id, 0, { startedAt: 1 });
		expect(await expectJson(getRaw(id, 0), 200, LlmCallRawSchema)).toEqual({
			generationId: id,
			call: 0,
			requestBody: null,
			attempts: [],
		});
	});

	it("rejects invalid calls", async () => {
		const id = addGeneration({ status: "complete" });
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
		const { user, generationId, stream } = await send("question");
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
				source: "project_instructions",
				text: expect.stringContaining("Cite the documents."),
			},
			{
				source: "project_documents",
				text: expect.stringContaining(
					`- ${notes.id}: Notes (text/plain, 5 chars)`,
				),
			},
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
		const { user, assistant, stream } = await send("question");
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
		const id = addGeneration({ status: "complete" });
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
		const id = addGeneration({ status: "error" });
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
		const { generationId, stream } = await send("question");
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
		const id = addGeneration({ status: "complete" });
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
		const id = addGeneration({ status: "running" });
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
		const id = addGeneration({ status: "error" });
		await expectError(getTokens(id, 0), 404, "not_found");
		saveTestLlmCall(t.db, id, 0, { startedAt: 0 });
		await expectJson(getTokens(id, 0), 200, LlmCallTokensSchema);
		await expectError(getTokens(id, 1), 404, "not_found");
		await expectError(getTokens(id, "x"), 400, "validation_error");
	});
});

describe("GET /api/generations/:id/events", () => {
	it("streams events with sequential ids until the terminal event", async () => {
		const { generationId, assistant, stream } = await send();
		const response = subscribe(generationId);
		stream.text("Hel", "lo");
		stream.finish();
		const events = await readEvents(response);
		expect(events.map((e) => e.event)).toEqual([
			"started",
			"llm-call-start",
			"part-start",
			"delta",
			"delta",
			"part-end",
			"usage",
			"finished",
		]);
		expect(events.map((e) => e.id)).toEqual([
			"1",
			"2",
			"3",
			"4",
			"5",
			"6",
			"7",
			"8",
		]);
		expect(events[0]?.json).toEqual({
			type: "started",
			seq: 1,
			generationId,
			conversationId,
			purpose: "reply",
			messageId: assistant.id,
		});
		// Sent before the LLM call of a generation without tools too.
		expect(events[1]?.json).toEqual({
			type: "llm-call-start",
			seq: 2,
			call: 0,
		});
		expect(events.at(-1)?.json).toMatchObject({
			type: "finished",
			seq: 8,
			finishReason: "stop",
			content: text("Hello"),
		});
	});

	it("resends only the events after Last-Event-ID on reconnect", async () => {
		const { generationId, stream } = await send();
		stream.text("a", "b");
		await settle();

		// Reconnect while running: replay after seq 4, then live events.
		const live = subscribe(generationId, "4");
		await settle();
		stream.text("c");
		stream.finish();
		const resumed = await readEvents(live);
		expect(resumed.map((e) => [e.id, e.event])).toEqual([
			["5", "delta"],
			["6", "part-end"],
			["7", "part-start"],
			["8", "delta"],
			["9", "part-end"],
			["10", "usage"],
			["11", "finished"],
		]);
		expect(resumed[1]?.json).toEqual({ type: "part-end", index: 0, seq: 6 });

		// Reconnect after the generation finished: the retained events are used.
		const late = await readEvents(subscribe(generationId, "9"));
		expect(late.map((e) => e.id)).toEqual(["10", "11"]);
		expect(late.at(-1)?.json).toMatchObject({
			type: "finished",
			content: text("ab").concat(text("c")),
		});
	});

	it("streams the error and aborted terminal events", async () => {
		const failed = await send("fail");
		failed.stream.fail({
			code: "authentication_failed",
			message: "Invalid API key",
			status: 401,
			details: { error: "bad key" },
			retryable: false,
		});
		const errorEvents = await readEvents(subscribe(failed.generationId));
		expect(errorEvents.at(-1)?.json).toMatchObject({
			type: "error",
			error: {
				code: "authentication_failed",
				message: "Invalid API key",
				status: 401,
				details: { error: "bad key" },
			},
			content: [],
		});
	});

	it("sends the stored final state once the live events are gone", async () => {
		await t.close();
		t = createTestContext({ eventRetentionMs: 0 });
		conversationId = createConversation(t.db, { title: "Chat" }).id;
		const { generationId, stream } = await send();
		stream.text("done");
		stream.finish();
		await t.runner.idle();
		await new Promise((resolve) => setTimeout(resolve, 5));

		const events = await readEvents(subscribe(generationId, "3"));
		expect(events).toHaveLength(1);
		expect(events[0]).toMatchObject({ id: "0", event: "finished" });
		expect(events[0]?.json).toMatchObject({
			type: "finished",
			seq: 0,
			content: text("done"),
		});
	});

	it("keeps the generation running when a subscriber disconnects", async () => {
		const { generationId, stream } = await send();
		const res = await subscribe(generationId);
		const reader = res.body?.getReader();
		const first = await reader?.read();
		expect(new TextDecoder().decode(first?.value)).toContain("event: started");
		await reader?.cancel();
		stream.text("still here");
		stream.finish();
		await t.runner.idle();
		const generation = await expectJson(
			t.request(`/api/generations/${generationId}`),
			200,
			GenerationSchema,
		);
		expect(generation.status).toBe("complete");
	});

	it("rejects a malformed Last-Event-ID", async () => {
		const { generationId, stream } = await send();
		stream.finish();
		await t.runner.idle();
		const error = await expectError(
			subscribe(generationId, "abc"),
			400,
			"validation_error",
		);
		expect(error.details?.target).toBe("header");
	});
});

describe("POST /api/generations/:id/abort", () => {
	function getGeneration(id: string) {
		return expectJson(
			t.request(`/api/generations/${id}`),
			200,
			GenerationSchema,
		);
	}

	it("aborts a running generation and keeps the partial output", async () => {
		const { generationId, assistant, stream } = await send();
		const events = subscribe(generationId);
		stream.emit(
			{ type: "part-start", index: 0, partType: "text" },
			{ type: "delta", index: 0, text: "partial" },
		);
		await settle();

		const result = await expectJson(
			t.json("POST", `/api/generations/${generationId}/abort`),
			200,
			GenerationSchema,
		);
		expect(result).toMatchObject({
			id: generationId,
			status: "aborted",
			messageId: assistant.id,
			output: text("partial"),
			finishedAt: expect.any(Number),
		});
		expect(result).toEqual(await getGeneration(generationId));
		expect(withStatus(t.db, getMessage(t.db, assistant.id))).toMatchObject({
			status: "aborted",
			content: text("partial"),
		});
		expect(stream.request.signal?.aborted).toBe(true);
		const received = await readEvents(events);
		expect(received.at(-1)?.json).toMatchObject({
			type: "aborted",
			content: text("partial"),
		});

		const again = await expectJson(
			t.json("POST", `/api/generations/${generationId}/abort`),
			200,
			GenerationSchema,
		);
		expect(again).toEqual(result);
	});

	it("returns a finished generation as it is", async () => {
		const { generationId, stream } = await send();
		stream.text("done");
		stream.finish();
		await t.runner.idle();
		const result = await expectJson(
			t.json("POST", `/api/generations/${generationId}/abort`),
			200,
			GenerationSchema,
		);
		expect(result).toMatchObject({
			id: generationId,
			status: "complete",
			output: text("done"),
		});
		expect(result).toEqual(await getGeneration(generationId));
	});
});
