import type { ContentPart, ModelContext } from "@caw/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createConversation } from "../db/conversations.ts";
import { type Db, openMemoryDatabase } from "../db/database.ts";
import {
	getLlmCallRaw,
	getLlmCalls,
	getToolRuns,
	type ToolRunRecord,
} from "../db/generation-records.ts";
import { createGeneration, getGeneration } from "../db/generations.ts";
import { getMessage } from "../db/messages.ts";
import { getLlmCallsWithContext } from "../db/test-helpers.ts";
import { SAVE_FAILED_ERROR_CODE } from "./errors.ts";
import { type GenerationPlan, replyPlan } from "./plan.ts";
import { GenerationRecorder } from "./recorder.ts";
import { MockLlmStream } from "./test-helpers.ts";
import type { RecordedLlmCall } from "./types.ts";

let db: Db;
let generationId: string;
let recorder: GenerationRecorder;
let warnings: string[];
let progress: {
	parts: ContentPart[];
	llmCalls: RecordedLlmCall[];
	toolRuns: ToolRunRecord[];
};

const context = (outputParts: number): ModelContext => ({
	system: [],
	tools: [],
	messages: [
		{ role: "user", parts: [{ ref: { message: "m1", part: 0 } }] },
		...(outputParts === 0
			? []
			: [
					{
						role: "assistant" as const,
						parts: Array.from({ length: outputParts }, (_, output) => ({
							ref: { output },
						})),
					},
				]),
	],
});

beforeEach(() => {
	db = openMemoryDatabase();
	warnings = [];
	const generation = createGeneration(db, {
		conversationId: createConversation(db, { title: "Chat" }).id,
		purpose: "reply",
		settings: { provider: "mock", model: "m" },
		providerSnapshot: { type: "openai" },
		inputMessageIds: [],
	});
	generationId = generation.id;
	recorder = new GenerationRecorder({
		db,
		generation,
		messageId: null,
		plan: replyPlan(generation.settings),
		now: () => 1000,
		logger: { warn: (message) => warnings.push(message) },
	});
	progress = { parts: [], llmCalls: [], toolRuns: [] };
});

afterEach(() => {
	db.$client.close();
});

function startCall(): MockLlmStream {
	const stream = new MockLlmStream({
		provider: { type: "openai" },
		settings: { provider: "mock", model: "m" },
		messages: [],
	});
	const outputStart = progress.parts.length;
	progress.llmCalls.push({
		record: {
			startedAt: 0,
			outputStart,
			context: context(outputStart),
			elidedToolResults: 0,
		},
		stream,
	});
	return stream;
}

function chunkRows() {
	return db.$client
		.prepare<
			[],
			{
				rowid: number;
				call: number;
				attempt: number;
				seq: number;
				chunks: string;
			}
		>(
			"SELECT rowid, call, attempt, seq, chunks FROM generation_response_chunks ORDER BY call, attempt, seq",
		)
		.all();
}

function positions() {
	return chunkRows().map(({ call, attempt, seq }) => [call, attempt, seq]);
}

function expectStored(call: number, stream: MockLlmStream) {
	const raw = stream.raw();
	expect(getLlmCallRaw(db, generationId, call)).toEqual({
		requestBody: raw.requestBody,
		attempts: raw.attempts.map(({ startedAt, responseChunks }) => ({
			startedAt,
			responseChunks,
		})),
	});
}

// Replaces the recorder with one writing the assistant message "reply".
function recordToReply(): void {
	db.$client
		.prepare(
			"INSERT INTO messages (id, conversation_id, role, content, generation_id, created_at) SELECT 'reply', conversation_id, 'assistant', '[]', id, 1 FROM generations WHERE id = ?",
		)
		.run(generationId);
	const generation = getGeneration(db, generationId);
	if (generation === undefined) throw new Error("no generation");
	recorder = new GenerationRecorder({
		db,
		generation,
		messageId: "reply",
		plan: replyPlan(generation.settings),
		now: () => 1000,
		logger: { warn: (message) => warnings.push(message) },
	});
}

// Makes writes to the table fail until the returned function is called.
function failWrites(table: string, operation = "INSERT"): () => void {
	db.$client.exec(
		`CREATE TRIGGER fail_writes BEFORE ${operation} ON ${table} BEGIN SELECT RAISE(ABORT, 'disk failure'); END`,
	);
	return () => db.$client.exec("DROP TRIGGER fail_writes");
}

// Makes any deletion from the generation records fail.
function forbidDeletes(): void {
	for (const table of [
		"generation_llm_calls",
		"generation_requests",
		"generation_attempts",
		"generation_response_chunks",
		"generation_tool_runs",
	]) {
		db.$client.exec(
			`CREATE TRIGGER no_delete_${table} BEFORE DELETE ON ${table} BEGIN SELECT RAISE(ABORT, 'deleted'); END`,
		);
	}
}

describe("flush", () => {
	it("leaves nothing of a failed save and writes it all at the next", () => {
		recordToReply();
		const stream = startCall();
		recorder.llmCallChanged(0);
		stream.text("a");
		progress.parts.push({ type: "text", text: "a" });
		recorder.contentChanged();

		// The chunks are written last.
		const restore = failWrites("generation_response_chunks");
		expect(() => recorder.flush(progress)).toThrow("disk failure");
		expect(getMessage(db, "reply")?.content).toEqual([]);
		expect(getLlmCalls(db, generationId)).toEqual([]);
		expect(getLlmCallRaw(db, generationId, 0)).toBeUndefined();

		restore();
		recorder.flush(progress);
		expect(getMessage(db, "reply")?.content).toEqual([
			{ type: "text", text: "a" },
		]);
		expect(getLlmCallsWithContext(db, generationId)).toEqual([
			{
				call: 0,
				startedAt: 0,
				outputStart: 0,
				context: context(0),
				elidedToolResults: 0,
				attempts: stream.rawData.attempts,
			},
		]);
		expectStored(0, stream);
	});
});

describe("closeLlmCall", () => {
	it("writes the call and its raw data when no flush came before", () => {
		const stream = startCall();
		stream.text("a");
		stream.finish("tool-calls");
		recorder.closeLlmCall(progress, 0);
		expect(warnings).toEqual([]);
		expect(getLlmCallsWithContext(db, generationId)).toEqual([
			{
				call: 0,
				startedAt: 0,
				outputStart: 0,
				context: context(0),
				elidedToolResults: 0,
				attempts: stream.rawData.attempts,
			},
		]);
		expectStored(0, stream);
	});

	it("leaves neither the call nor its raw data when the save fails", () => {
		const stream = startCall();
		recorder.llmCallChanged(0);
		stream.text("a");
		stream.finish("tool-calls");
		const restore = failWrites("generation_response_chunks");
		recorder.closeLlmCall(progress, 0);
		expect(warnings).toEqual([expect.stringContaining("disk failure")]);
		expect(getLlmCalls(db, generationId)).toEqual([]);
		expect(getLlmCallRaw(db, generationId, 0)).toBeUndefined();

		restore();
		recorder.flush(progress);
		expect(getLlmCalls(db, generationId)).toHaveLength(1);
		expectStored(0, stream);
	});

	it("writes the changed content with the call", () => {
		recordToReply();
		const stream = startCall();
		recorder.llmCallChanged(0);
		stream.text("a");
		progress.parts.push({ type: "text", text: "a" });
		recorder.contentChanged();
		stream.finish("tool-calls");
		recorder.closeLlmCall(progress, 0);
		expect(warnings).toEqual([]);
		expect(getLlmCalls(db, generationId)).toHaveLength(1);
		expect(getMessage(db, "reply")?.content).toEqual(progress.parts);
	});

	it("leaves neither the call nor the content when the save fails", () => {
		recordToReply();
		const stream = startCall();
		recorder.llmCallChanged(0);
		stream.text("a");
		progress.parts.push({ type: "text", text: "a" });
		recorder.contentChanged();
		stream.finish("tool-calls");
		const restore = failWrites("generation_response_chunks");
		recorder.closeLlmCall(progress, 0);
		expect(warnings).toEqual([expect.stringContaining("disk failure")]);
		expect(getLlmCalls(db, generationId)).toEqual([]);
		expect(getMessage(db, "reply")?.content).toEqual([]);

		restore();
		recorder.flush(progress);
		expect(getLlmCalls(db, generationId)).toHaveLength(1);
		expect(getMessage(db, "reply")?.content).toEqual(progress.parts);
	});
});

describe("LLM calls", () => {
	it("are read back as recorded, with their retries, output ranges and contexts", () => {
		const first = startCall();
		first.rawData.attempts = [{ startedAt: 1 }];
		recorder.llmCallChanged(0);
		recorder.flush(progress);
		expect(getLlmCallsWithContext(db, generationId)).toEqual([
			{
				call: 0,
				startedAt: 0,
				outputStart: 0,
				context: context(0),
				elidedToolResults: 0,
				attempts: [{ startedAt: 1 }],
			},
		]);

		// Attempts are noticed without llmCallChanged, also when only one ended.
		const failed = {
			startedAt: 1,
			finishedAt: 2,
			status: 503,
			error: "HTTP 503: busy",
		};
		first.rawData.attempts = [failed];
		recorder.flush(progress);
		expect(getLlmCalls(db, generationId)[0]?.attempts).toEqual([failed]);

		const call = progress.llmCalls[0];
		if (call === undefined) throw new Error("no call");
		first.rawData.attempts = [
			failed,
			{ startedAt: 4, finishedAt: 6, status: 200 },
		];
		progress.parts.push(
			{ type: "text", text: "Fetching" },
			{ type: "tool-call", toolCallId: "call_1", toolName: "t", input: {} },
		);
		call.record.usage = {
			inputTokens: 1,
			outputTokens: 2,
			totalTokens: 3,
			reasoningTokens: 4,
			cachedInputTokens: 5,
			cacheWriteInputTokens: 6,
		};
		call.record.providerUsage = { prompt_tokens: 1, details: { cached: 5 } };
		call.record.finishReason = "tool-calls";
		call.record.finishedAt = 6;
		call.record.outputEnd = 2;
		recorder.llmCallChanged(0);
		recorder.closeLlmCall(progress, 0);
		progress.toolRuns.push({
			call: 0,
			toolCallId: "call_1",
			toolName: "t",
			callPart: 1,
			startedAt: 7,
		});
		recorder.toolRunChanged(0);
		recorder.flush(progress);
		expect(getToolRuns(db, generationId)).toEqual([
			{
				seq: 0,
				call: 0,
				toolCallId: "call_1",
				toolName: "t",
				callPart: 1,
				startedAt: 7,
			},
		]);
		const run = progress.toolRuns[0];
		if (run === undefined) throw new Error("no run");
		run.finishedAt = 9;
		run.isError = true;
		progress.parts.push({
			type: "tool-result",
			toolCallId: "call_1",
			toolName: "t",
			isError: true,
			output: {},
		});
		run.resultPart = 2;
		recorder.toolRunChanged(0);

		const second = startCall();
		second.text("done");
		progress.parts.push({ type: "text", text: "done" });
		second.finish();
		recorder.llmCallChanged(1);
		expect(recorder.finalize(progress, { status: "complete" })).toMatchObject({
			type: "finished",
			finishReason: null,
			usage: {
				inputTokens: 1,
				outputTokens: 2,
				totalTokens: 3,
				reasoningTokens: 4,
				cachedInputTokens: 5,
				cacheWriteInputTokens: 6,
			},
		});
		expect(getLlmCallsWithContext(db, generationId)).toEqual([
			{
				call: 0,
				startedAt: 0,
				finishedAt: 6,
				attempts: [failed, { startedAt: 4, finishedAt: 6, status: 200 }],
				usage: {
					inputTokens: 1,
					outputTokens: 2,
					totalTokens: 3,
					reasoningTokens: 4,
					cachedInputTokens: 5,
					cacheWriteInputTokens: 6,
				},
				providerUsage: { prompt_tokens: 1, details: { cached: 5 } },
				finishReason: "tool-calls",
				outputStart: 0,
				outputEnd: 2,
				context: context(0),
				elidedToolResults: 0,
			},
			{
				call: 1,
				startedAt: 0,
				finishedAt: 1000,
				attempts: [{ startedAt: 0, finishedAt: 1, status: 200 }],
				outputStart: 3,
				outputEnd: 4,
				context: context(3),
				elidedToolResults: 0,
			},
		]);
		expect(getToolRuns(db, generationId)).toEqual([
			{
				seq: 0,
				call: 0,
				toolCallId: "call_1",
				toolName: "t",
				callPart: 1,
				resultPart: 2,
				startedAt: 7,
				finishedAt: 9,
				isError: true,
			},
		]);
	});

	it("end with the output so far when the generation ends during the call", () => {
		const stream = startCall();
		progress.parts.push({ type: "text", text: "half" });
		stream.text("half");
		recorder.llmCallChanged(0);
		recorder.flush(progress);
		expect(getLlmCalls(db, generationId)[0]?.outputEnd).toBeUndefined();
		recorder.finalize(progress, { status: "aborted" });
		expect(getLlmCalls(db, generationId)[0]).toMatchObject({
			finishedAt: 1000,
			outputStart: 0,
			outputEnd: 1,
		});
	});

	it("are written only when they changed", () => {
		startCall();
		recorder.llmCallChanged(0);
		recorder.closeLlmCall(progress, 0);
		const first = progress.llmCalls[0];
		if (first !== undefined) {
			first.record.finishedAt = 5;
			first.record.outputEnd = 0;
		}
		recorder.llmCallChanged(0);
		recorder.flush(progress);
		const saved = getLlmCallsWithContext(db, generationId);

		for (const [name, operation] of [
			["insert", "INSERT"],
			["update", "UPDATE"],
		] as const) {
			for (const table of ["generation_llm_calls", "generation_attempts"]) {
				db.$client.exec(
					`CREATE TRIGGER fail_${name}_${table} BEFORE ${operation} ON ${table} WHEN new.call = 0 BEGIN SELECT RAISE(ABORT, 'written again'); END`,
				);
			}
		}
		recorder.flush(progress);
		startCall();
		recorder.llmCallChanged(1);
		recorder.flush(progress);
		recorder.finalize(progress, { status: "complete" });
		expect(warnings).toEqual([]);
		const calls = getLlmCallsWithContext(db, generationId);
		expect(calls).toHaveLength(2);
		expect(calls[0]).toEqual(saved[0]);
	});

	it("are written again after a failed save", () => {
		const stream = startCall();
		recorder.llmCallChanged(0);
		const restore = failWrites("generation_llm_calls");
		expect(() => recorder.flush(progress)).toThrow("disk failure");
		restore();
		recorder.flush(progress);
		expect(getLlmCalls(db, generationId)).toHaveLength(1);

		const restoreChunks = failWrites("generation_response_chunks");
		stream.finish();
		expect(recorder.finalize(progress, { status: "complete" })).toMatchObject({
			error: { code: "save_failed" },
		});
		expect(getLlmCalls(db, generationId)[0]?.finishedAt).toBeUndefined();
		restoreChunks();
		recorder.finalize(progress, { status: "complete" });
		expect(getLlmCalls(db, generationId)[0]?.finishedAt).toBe(1000);
	});

	it("are saved with their attempts and tool runs by upserts, never deleting rows", () => {
		forbidDeletes();
		const first = startCall();
		first.rawData.attempts = [{ startedAt: 1 }];
		recorder.llmCallChanged(0);
		recorder.flush(progress);
		first.rawData.attempts = [
			{ startedAt: 1, finishedAt: 2, status: 503, error: "HTTP 503" },
			{ startedAt: 3 },
		];
		recorder.flush(progress);
		first.rawData.attempts[1] = { startedAt: 3, finishedAt: 4, status: 200 };
		first.finish("tool-calls");
		recorder.closeLlmCall(progress, 0);
		for (const toolCallId of ["call_1", "call_2"]) {
			progress.toolRuns.push({
				call: 0,
				toolCallId,
				toolName: "t",
				callPart: progress.toolRuns.length,
				startedAt: 5,
			});
			recorder.toolRunChanged(progress.toolRuns.length - 1);
		}
		recorder.flush(progress);
		for (const run of progress.toolRuns) run.finishedAt = 6;
		recorder.toolRunChanged(0);
		recorder.toolRunChanged(1);
		recorder.finalize(progress, { status: "complete" });
		expect(warnings).toEqual([]);
		expect(getLlmCalls(db, generationId)[0]?.attempts).toEqual([
			{ startedAt: 1, finishedAt: 2, status: 503, error: "HTTP 503" },
			{ startedAt: 3, finishedAt: 4, status: 200 },
		]);
		expect(
			getToolRuns(db, generationId).map((run) => [run.seq, run.finishedAt]),
		).toEqual([
			[0, 6],
			[1, 6],
		]);
	});
});

describe("tool runs", () => {
	it("of the application are recorded without an LLM call", () => {
		progress.parts.push({
			type: "tool-call",
			toolCallId: "app_1",
			toolName: "web_fetch",
			input: { url: "https://a.example/" },
			origin: "app",
		});
		progress.toolRuns.push({
			call: null,
			toolCallId: "app_1",
			toolName: "web_fetch",
			callPart: 0,
			startedAt: 1,
		});
		recorder.toolRunChanged(0);
		recorder.flush(progress);
		expect(getLlmCalls(db, generationId)).toEqual([]);
		expect(getToolRuns(db, generationId)).toEqual([
			{
				seq: 0,
				call: null,
				toolCallId: "app_1",
				toolName: "web_fetch",
				callPart: 0,
				startedAt: 1,
			},
		]);
	});

	it("are written with the row of their LLM call when it is not saved yet", () => {
		startCall();
		recorder.llmCallChanged(0);
		const restore = failWrites("generation_llm_calls");
		recorder.closeLlmCall(progress, 0);
		restore();
		progress.toolRuns.push({
			call: 0,
			toolCallId: "call_1",
			toolName: "t",
			callPart: 0,
			startedAt: 1,
		});
		recorder.toolRunChanged(0);
		recorder.flush(progress);
		expect(getLlmCalls(db, generationId)).toHaveLength(1);
		expect(getToolRuns(db, generationId)).toHaveLength(1);
	});
});

describe("raw data", () => {
	it("is appended by each flush, leaving the stored rows alone", () => {
		failWrites("generation_response_chunks", "UPDATE");
		const stream = startCall();
		recorder.flush(progress);
		expectStored(0, stream);
		expect(positions()).toEqual([]);

		stream.text("a", "b");
		recorder.flush(progress);
		expectStored(0, stream);
		const first = chunkRows();
		expect(first).toMatchObject([{ call: 0, attempt: 0, seq: 0 }]);

		recorder.flush(progress);
		expect(chunkRows()).toEqual(first);

		stream.text("c");
		recorder.flush(progress);
		expectStored(0, stream);
		expect(chunkRows().slice(0, 1)).toEqual(first);

		stream.finish();
		recorder.finalize(progress, { status: "complete" });
		expectStored(0, stream);
		expect(chunkRows().slice(0, 1)).toEqual(first);
		expect(positions()).toEqual([
			[0, 0, 0],
			[0, 0, 4],
			[0, 0, 7],
		]);
	});

	it("keeps the chunks of each attempt, the response of a retried one included", () => {
		const stream = startCall();
		const busy = { t: 3, data: '{"error":"overloaded"}' };
		stream.rawData.attempts = [
			{
				startedAt: 1,
				finishedAt: 4,
				status: 529,
				error: "HTTP 529: {...",
				responseChunks: [busy],
			},
		];
		recorder.flush(progress);
		expectStored(0, stream);
		stream.rawData.attempts.push({ startedAt: 10, status: 200 });
		stream.text("a");
		recorder.flush(progress);
		stream.text("b");
		stream.finish();
		recorder.finalize(progress, { status: "complete" });
		expectStored(0, stream);
		expect(getLlmCallRaw(db, generationId, 0)?.attempts[0]).toEqual({
			startedAt: 1,
			responseChunks: [busy],
		});
		expect(positions()).toEqual([
			[0, 0, 0],
			[0, 1, 0],
			[0, 1, 3],
		]);
	});

	it("saves the request body only when it is new or has changed", () => {
		const stream = startCall();
		recorder.flush(progress);
		const restore = failWrites("generation_requests");
		stream.text("a");
		recorder.flush(progress);
		expectStored(0, stream);
		restore();

		stream.rawData.requestBody = '{"changed":true}';
		recorder.flush(progress);
		expectStored(0, stream);
		expect(positions()).toEqual([[0, 0, 0]]);
	});

	it("is kept apart for each call", () => {
		const first = startCall();
		first.rawData.requestBody = '{"call":0}';
		first.text("a");
		recorder.flush(progress);
		first.finish("tool-calls");
		recorder.closeLlmCall(progress, 0);
		recorder.flush(progress);
		const second = startCall();
		second.rawData.requestBody = '{"call":1}';
		second.text("b");
		recorder.flush(progress);
		second.finish();
		recorder.finalize(progress, { status: "complete" });

		expectStored(0, first);
		expectStored(1, second);
		expect(positions()).toEqual([
			[0, 0, 0],
			[0, 0, 3],
			[1, 0, 0],
			[1, 0, 3],
		]);
	});

	it("is saved by the next flush after one failed", () => {
		const stream = startCall();
		stream.text("a");
		recorder.flush(progress);
		const restore = failWrites("generation_response_chunks");
		stream.text("b");
		expect(() => recorder.flush(progress)).toThrow("disk failure");
		restore();
		stream.text("c");
		recorder.flush(progress);
		expectStored(0, stream);
		expect(positions()).toEqual([
			[0, 0, 0],
			[0, 0, 3],
		]);
	});

	it("is saved by finalize when the end of the call failed to save it", () => {
		const stream = startCall();
		stream.text("a");
		recorder.flush(progress);
		const restore = failWrites("generation_response_chunks");
		stream.finish("tool-calls");
		recorder.closeLlmCall(progress, 0);
		expect(warnings).toEqual([expect.stringContaining("disk failure")]);
		restore();
		const second = startCall();
		second.finish();
		recorder.finalize(progress, { status: "complete" });
		expectStored(0, stream);
		expectStored(1, second);
	});

	it("is saved again after the transaction of finalize was rolled back", () => {
		const first = startCall();
		first.text("a");
		recorder.flush(progress);
		first.text("b");
		const second = startCall();
		second.text("c");
		// The first call's chunks are written before the second's fail.
		db.$client.exec(
			"CREATE TRIGGER fail_second BEFORE INSERT ON generation_response_chunks WHEN new.call = 1 BEGIN SELECT RAISE(ABORT, 'disk failure'); END",
		);
		expect(recorder.finalize(progress, { status: "complete" })).toMatchObject({
			type: "error",
			error: { code: "save_failed" },
		});
		expect(positions()).toEqual([[0, 0, 0]]);
		expect(getLlmCallRaw(db, generationId, 1)).toBeUndefined();

		db.$client.exec("DROP TRIGGER fail_second");
		recorder.finalize(progress, { status: "complete" });
		expect(getGeneration(db, generationId)?.status).toBe("complete");
		expectStored(0, first);
		expectStored(1, second);
	});
});

describe("the plan's saveResult", () => {
	function recordWith(saveResult: GenerationPlan["saveResult"]): void {
		const generation = getGeneration(db, generationId);
		if (generation === undefined) throw new Error("no generation");
		recorder = new GenerationRecorder({
			db,
			generation,
			messageId: null,
			plan: { ...replyPlan(generation.settings), saveResult },
			now: () => 1000,
			logger: { warn: (message) => warnings.push(message) },
		});
		progress.parts.push({ type: "text", text: "result" });
	}

	it("gets the output of a completed generation", () => {
		const results: (readonly ContentPart[])[] = [];
		recordWith((parts) => results.push(parts));
		recorder.finalize(progress, { status: "complete" });
		expect(results).toEqual([[{ type: "text", text: "result" }]]);
	});

	it.each([
		{ status: "aborted" as const },
		{ status: "error" as const, error: { code: "x", message: "x" } },
	])("is not called when the generation ends as $status", (outcome) => {
		const results: (readonly ContentPart[])[] = [];
		recordWith((parts) => results.push(parts));
		recorder.finalize(progress, outcome);
		expect(results).toEqual([]);
	});

	it("shares the transaction that saves the output", () => {
		recordWith(() => {
			throw new Error("not saved");
		});
		expect(recorder.finalize(progress, { status: "complete" })).toMatchObject({
			type: "error",
			error: { code: SAVE_FAILED_ERROR_CODE },
		});
		expect(getGeneration(db, generationId)).toMatchObject({
			status: "error",
			output: null,
		});
	});
});
