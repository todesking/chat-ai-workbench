import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createConversation } from "../db/conversations.ts";
import { type Db, openMemoryDatabase } from "../db/database.ts";
import {
	createGeneration,
	getGeneration,
	getGenerationRaw,
} from "../db/generations.ts";
import type { ContentPart } from "../shared/json.ts";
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
		record: { startedAt: 0, attempts: [], toolRuns: [] },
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
