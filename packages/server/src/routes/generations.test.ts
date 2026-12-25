import {
	createConversation,
	createProject,
	createTextProjectDocument,
	getMessageByGenerationId,
	softDeleteConversation,
} from "@caw/core";
import {
	addMessage,
	createToolRegistry,
	defineTool,
	saveTestLlmCall,
	saveTestToolRuns,
	settle,
	updateGeneration,
} from "@caw/core/testing";
import {
	GenerationPageSchema,
	GenerationSchema,
	type GenerationToolRun,
	LlmCallRawSchema,
	type MessageContent,
	PostMessagesResultSchema,
} from "@caw/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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
			addGeneration(t, conversationId, { now }),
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
		const created = [1, 2, 3].map((now) =>
			addGeneration(t, conversationId, { now }),
		);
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
		const reply = addGeneration(t, conversationId, { now: 1 });
		const title = addGeneration(t, conversationId, {
			now: 2,
			purpose: "title",
		});
		const failed = addGeneration(t, conversationId, {
			now: 3,
			status: "error",
		});
		const remote = addGeneration(t, conversationId, {
			now: 4,
			provider: "remote",
		});
		const model2 = addGeneration(t, conversationId, {
			now: 5,
			model: "model-2",
		});
		const elsewhere = addGeneration(t, conversationId, {
			now: 6,
			conversationId: other,
		});
		const both = addGeneration(t, conversationId, {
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
		const kept = addGeneration(t, conversationId, { now: 1 });
		const gone = addGeneration(t, conversationId, {
			now: 2,
			conversationId: trashed,
		});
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
		const { assistant, generationId, stream } = await send(t, conversationId);
		stream.rawData.attempts = [
			{ startedAt: 0, finishedAt: 1, status: 503, error: "busy" },
			{ startedAt: 2, finishedAt: 3, status: 200 },
		];
		stream.text("hello");
		stream.finish("stop", { inputTokens: 5, outputTokens: 6 });
		await t.runner.idle();
		const failed = addGeneration(t, conversationId, {
			now: 1,
			status: "error",
		});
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
			const id = addGeneration(t, conversationId, { now, status: "complete" });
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
		const { user, assistant, generationId, stream } = await send(
			t,
			conversationId,
		);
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
		const { generationId, stream } = await send(t, conversationId);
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
		const { generationId, stream } = await send(t, conversationId);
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
		const { generationId, stream } = await send(t, conversationId);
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
		const { generationId, stream } = await send(t, conversationId);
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

		const old = addGeneration(t, conversationId, { status: "complete" });
		updateGeneration(t.db, old, { finishedAt: 1 });
		const unrecorded = await expectJson(
			t.request(`/api/generations/${old}`),
			200,
			GenerationSchema,
		);
		expect(unrecorded).toMatchObject({ status: "complete", output: null });
	});

	it("returns the reasoning and text parts of the output", async () => {
		const id = addGeneration(t, conversationId, { status: "complete" });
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
		const generationId = addGeneration(t, conversationId, {
			status: "complete",
		});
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

		const first = await send(t, conversationId);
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

		const first = await send(t, conversationId);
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
