import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createConversation } from "../db/conversations.ts";
import { type Db, openMemoryDatabase } from "../db/database.ts";
import { getGenerationSteps } from "../db/generation-steps.ts";
import {
	createGeneration,
	getGeneration,
	getGenerationRaw,
} from "../db/generations.ts";
import { getMessage } from "../db/messages.ts";
import type { ContentPart } from "../shared/content.ts";
import { GenerationRecorder, type RecordedStep } from "./recorder.ts";
import { MockLlmStream } from "./test-helpers.ts";

let db: Db;
let generationId: string;
let recorder: GenerationRecorder;
let warnings: string[];
let progress: { parts: ContentPart[]; steps: RecordedStep[] };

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
		now: () => 1000,
		logger: { warn: (message) => warnings.push(message) },
	});
	progress = { parts: [], steps: [] };
});

afterEach(() => {
	db.$client.close();
});

function startStep(): MockLlmStream {
	const stream = new MockLlmStream({
		provider: { type: "openai" },
		settings: { provider: "mock", model: "m" },
		messages: [],
	});
	progress.steps.push({
		record: { kind: "llm", startedAt: 0, attempts: [], toolRuns: [] },
		stream,
	});
	return stream;
}

function chunkRows() {
	return db.$client
		.prepare<[], { rowid: number; step: number; seq: number; chunks: string }>(
			"SELECT rowid, step, seq, chunks FROM generation_raw_chunks ORDER BY step, seq",
		)
		.all();
}

function positions() {
	return chunkRows().map(({ step, seq }) => [step, seq]);
}

function expectStored(step: number, stream: MockLlmStream) {
	expect(getGenerationRaw(db, generationId, step)).toEqual({
		generationId,
		step,
		requestBody: stream.rawData.requestBody,
		responseChunks: stream.rawData.responseChunks,
	});
}

// Makes writes to the table fail until the returned function is called.
function failWrites(table: string, operation = "INSERT"): () => void {
	db.$client.exec(
		`CREATE TRIGGER fail_writes BEFORE ${operation} ON ${table} BEGIN SELECT RAISE(ABORT, 'disk failure'); END`,
	);
	return () => db.$client.exec("DROP TRIGGER fail_writes");
}

describe("flush", () => {
	it("leaves nothing of a failed save and writes it all at the next", () => {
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
			now: () => 1000,
			logger: { warn: (message) => warnings.push(message) },
		});
		const stream = startStep();
		recorder.stepChanged(0);
		stream.text("a");
		progress.parts.push({ type: "text", text: "a" });
		recorder.contentChanged();

		// The chunks are written last.
		const restore = failWrites("generation_raw_chunks");
		expect(() => recorder.flush(progress)).toThrow("disk failure");
		expect(getMessage(db, "reply")?.content).toEqual([]);
		expect(getGenerationSteps(db, generationId)).toEqual([]);
		expect(getGenerationRaw(db, generationId, 0)).toBeUndefined();

		restore();
		recorder.flush(progress);
		expect(getMessage(db, "reply")?.content).toEqual([
			{ type: "text", text: "a" },
		]);
		expect(getGenerationSteps(db, generationId)).toEqual([
			{
				kind: "llm",
				startedAt: 0,
				attempts: stream.rawData.attempts,
				toolRuns: [],
			},
		]);
		expectStored(0, stream);
	});
});

describe("closeStep", () => {
	it("writes the step and its raw data when no flush came before", () => {
		const stream = startStep();
		stream.text("a");
		stream.finish("tool-calls");
		recorder.closeStep(progress, 0);
		expect(warnings).toEqual([]);
		expect(getGenerationSteps(db, generationId)).toEqual([
			{
				kind: "llm",
				startedAt: 0,
				attempts: stream.rawData.attempts,
				toolRuns: [],
			},
		]);
		expectStored(0, stream);
	});

	it("leaves neither the step nor its raw data when the save fails", () => {
		const stream = startStep();
		recorder.stepChanged(0);
		stream.text("a");
		stream.finish("tool-calls");
		const restore = failWrites("generation_raw_chunks");
		recorder.closeStep(progress, 0);
		expect(warnings).toEqual([expect.stringContaining("disk failure")]);
		expect(getGenerationSteps(db, generationId)).toEqual([]);
		expect(getGenerationRaw(db, generationId, 0)).toBeUndefined();

		restore();
		recorder.flush(progress);
		expect(getGenerationSteps(db, generationId)).toHaveLength(1);
		expectStored(0, stream);
	});
});

describe("steps", () => {
	it("are read back as recorded, retries and tool runs included", () => {
		const first = startStep();
		first.rawData.attempts = [{ startedAt: 1 }];
		recorder.stepChanged(0);
		recorder.flush(progress);
		expect(getGenerationSteps(db, generationId)).toEqual([
			{ kind: "llm", startedAt: 0, attempts: [{ startedAt: 1 }], toolRuns: [] },
		]);

		// Attempts are noticed without stepChanged, also when only one ended.
		const failed = {
			startedAt: 1,
			finishedAt: 2,
			status: 503,
			error: "HTTP 503: busy",
		};
		first.rawData.attempts = [failed];
		recorder.flush(progress);
		expect(getGenerationSteps(db, generationId)[0]?.attempts).toEqual([failed]);

		const step = progress.steps[0];
		if (step === undefined) throw new Error("no step");
		first.rawData.attempts = [
			failed,
			{ startedAt: 4, finishedAt: 6, status: 200 },
		];
		step.record.usage = {
			inputTokens: 1,
			outputTokens: 2,
			totalTokens: 3,
			reasoningTokens: 4,
			cachedInputTokens: 5,
			cacheWriteInputTokens: 6,
		};
		step.record.providerUsage = { prompt_tokens: 1, details: { cached: 5 } };
		step.record.finishReason = "tool-calls";
		recorder.closeStep(progress, 0);
		step.record.toolRuns.push({
			toolCallId: "call_1",
			toolName: "web_fetch",
			startedAt: 7,
			finishedAt: 9,
			isError: true,
		});
		step.record.finishedAt = 10;
		recorder.stepChanged(0);

		startStep().finish();
		recorder.stepChanged(1);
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
		expect(getGenerationSteps(db, generationId)).toEqual([
			{
				kind: "llm",
				startedAt: 0,
				finishedAt: 10,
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
				toolRuns: [
					{
						toolCallId: "call_1",
						toolName: "web_fetch",
						startedAt: 7,
						finishedAt: 9,
						isError: true,
					},
				],
			},
			{
				kind: "llm",
				startedAt: 0,
				finishedAt: 1000,
				attempts: [{ startedAt: 0, finishedAt: 1, status: 200 }],
				toolRuns: [],
			},
		]);
	});

	it("are written only when they changed", () => {
		startStep();
		recorder.stepChanged(0);
		recorder.closeStep(progress, 0);
		const first = progress.steps[0];
		if (first !== undefined) first.record.finishedAt = 5;
		recorder.flush(progress);
		const saved = getGenerationSteps(db, generationId);

		for (const [name, operation] of [
			["insert", "INSERT"],
			["update", "UPDATE"],
		] as const) {
			db.$client.exec(
				`CREATE TRIGGER fail_${name} BEFORE ${operation} ON generation_steps WHEN new.step = 0 BEGIN SELECT RAISE(ABORT, 'written again'); END`,
			);
		}
		recorder.flush(progress);
		startStep();
		recorder.stepChanged(1);
		recorder.flush(progress);
		recorder.finalize(progress, { status: "complete" });
		expect(warnings).toEqual([]);
		const steps = getGenerationSteps(db, generationId);
		expect(steps).toHaveLength(2);
		expect(steps[0]).toEqual(saved[0]);
	});

	it("are written again after a failed save", () => {
		const stream = startStep();
		recorder.stepChanged(0);
		const restore = failWrites("generation_steps");
		expect(() => recorder.flush(progress)).toThrow("disk failure");
		restore();
		recorder.flush(progress);
		expect(getGenerationSteps(db, generationId)).toHaveLength(1);

		const restoreChunks = failWrites("generation_raw_chunks");
		stream.finish();
		expect(recorder.finalize(progress, { status: "complete" })).toMatchObject({
			error: { code: "save_failed" },
		});
		expect(getGenerationSteps(db, generationId)[0]?.finishedAt).toBeUndefined();
		restoreChunks();
		recorder.finalize(progress, { status: "complete" });
		expect(getGenerationSteps(db, generationId)[0]?.finishedAt).toBe(1000);
	});
});

describe("raw data", () => {
	it("is appended by each flush, leaving the stored rows alone", () => {
		failWrites("generation_raw_chunks", "UPDATE");
		const stream = startStep();
		recorder.flush(progress);
		expectStored(0, stream);
		expect(positions()).toEqual([]);

		stream.text("a", "b");
		recorder.flush(progress);
		expectStored(0, stream);
		const first = chunkRows();
		expect(first).toMatchObject([{ step: 0, seq: 0 }]);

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
			[0, 0],
			[0, 4],
			[0, 7],
		]);
	});

	it("saves the request body only when it is new or has changed", () => {
		const stream = startStep();
		recorder.flush(progress);
		const restore = failWrites("generation_raw");
		stream.text("a");
		recorder.flush(progress);
		expectStored(0, stream);
		restore();

		stream.rawData.requestBody = '{"changed":true}';
		recorder.flush(progress);
		expectStored(0, stream);
		expect(positions()).toEqual([[0, 0]]);
	});

	it("is kept apart for each step", () => {
		const first = startStep();
		first.rawData.requestBody = '{"step":0}';
		first.text("a");
		recorder.flush(progress);
		first.finish("tool-calls");
		recorder.closeStep(progress, 0);
		recorder.flush(progress);
		const second = startStep();
		second.rawData.requestBody = '{"step":1}';
		second.text("b");
		recorder.flush(progress);
		second.finish();
		recorder.finalize(progress, { status: "complete" });

		expectStored(0, first);
		expectStored(1, second);
		expect(positions()).toEqual([
			[0, 0],
			[0, 3],
			[1, 0],
			[1, 3],
		]);
	});

	it("is saved by the next flush after one failed", () => {
		const stream = startStep();
		stream.text("a");
		recorder.flush(progress);
		const restore = failWrites("generation_raw_chunks");
		stream.text("b");
		expect(() => recorder.flush(progress)).toThrow("disk failure");
		restore();
		stream.text("c");
		recorder.flush(progress);
		expectStored(0, stream);
		expect(positions()).toEqual([
			[0, 0],
			[0, 3],
		]);
	});

	it("is saved by finalize when the end of the step failed to save it", () => {
		const stream = startStep();
		stream.text("a");
		recorder.flush(progress);
		const restore = failWrites("generation_raw_chunks");
		stream.finish("tool-calls");
		recorder.closeStep(progress, 0);
		expect(warnings).toEqual([expect.stringContaining("disk failure")]);
		restore();
		const second = startStep();
		second.finish();
		recorder.finalize(progress, { status: "complete" });
		expectStored(0, stream);
		expectStored(1, second);
	});

	it("is saved again after the transaction of finalize was rolled back", () => {
		const first = startStep();
		first.text("a");
		recorder.flush(progress);
		first.text("b");
		const second = startStep();
		second.text("c");
		// The first step's chunks are written before the second's fail.
		db.$client.exec(
			"CREATE TRIGGER fail_second BEFORE INSERT ON generation_raw_chunks WHEN new.step = 1 BEGIN SELECT RAISE(ABORT, 'disk failure'); END",
		);
		expect(recorder.finalize(progress, { status: "complete" })).toMatchObject({
			type: "error",
			error: { code: "save_failed" },
		});
		expect(positions()).toEqual([[0, 0]]);
		expect(getGenerationRaw(db, generationId, 1)).toBeUndefined();

		db.$client.exec("DROP TRIGGER fail_second");
		recorder.finalize(progress, { status: "complete" });
		expect(getGeneration(db, generationId)?.status).toBe("complete");
		expectStored(0, first);
		expectStored(1, second);
	});
});
