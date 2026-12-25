import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
	GenerationAttempt,
	GenerationUsage,
	JsonValue,
	ResponseChunk,
} from "@caw/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	type Db,
	hasPendingMigrations,
	migrateDatabase,
	openMemoryDatabase,
} from "./database.ts";
import {
	appendResponseChunks,
	getLlmCalls,
	getToolRuns,
	saveRequestBody,
	withStepTotals,
} from "./generation-records.ts";
import { getGeneration } from "./generations.ts";
import {
	migrationsBefore,
	saveTestLlmCall,
	saveTestToolRuns,
} from "./test-helpers.ts";

let dir: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "caw-db-"));
});

afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

function tableNamesOf(db: Db): string[] {
	return db.$client
		.prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
		.pluck()
		.all()
		.map(String);
}

// The migration that discards the rows of the step tables, which the earlier
// migrations moved around: their tests stop before it.
const DISCARD_STEPS = "0028_discard-generation-steps";

function migrateKeepingSteps(db: Db): void {
	migrateDatabase(db, {
		migrationsFolder: migrationsBefore(join(dir, "kept"), DISCARD_STEPS),
	});
}

type GenerationStepKind = "llm" | "prefetch";

// A step as the API gave it when the step tables were in use.
type GenerationStep = {
	kind: GenerationStepKind;
	startedAt: number;
	finishedAt?: number;
	attempts: GenerationAttempt[];
	usage?: GenerationUsage;
	providerUsage?: JsonValue;
	finishReason?: string;
	toolRuns: {
		toolCallId: string;
		toolName: string;
		startedAt: number;
		finishedAt?: number;
		isError?: boolean;
	}[];
};

type OldStepRow = {
	step: number;
	kind: GenerationStepKind;
	started_at: number;
	finished_at: number | null;
	finish_reason: string | null;
	input_tokens: number | null;
	output_tokens: number | null;
	total_tokens: number | null;
	reasoning_tokens: number | null;
	cached_input_tokens: number | null;
	cache_write_input_tokens: number | null;
	provider_usage: string | null;
};

type OldAttemptRow = {
	step: number;
	started_at: number;
	finished_at: number | null;
	status: number | null;
	error: string | null;
};

type OldToolRunRow = {
	step: number;
	tool_call_id: string;
	tool_name: string;
	started_at: number;
	finished_at: number | null;
	is_error: number | null;
};

// The steps of a generation in the step tables that the migrations before
// DISCARD_STEPS leave, in the shape the API gave them.
function keptSteps(db: Db, generationId: string): GenerationStep[] {
	const all = <T>(sql: string) =>
		db.$client.prepare<[string], T>(sql).all(generationId);
	const attempts = all<OldAttemptRow>(
		"SELECT * FROM generation_attempts WHERE generation_id = ? ORDER BY step, attempt",
	);
	const toolRuns = all<OldToolRunRow>(
		"SELECT * FROM generation_tool_runs WHERE generation_id = ? ORDER BY step, position",
	);
	const optional = <T>(value: T | null) => value ?? undefined;
	return all<OldStepRow>(
		"SELECT * FROM generation_steps WHERE generation_id = ? ORDER BY step",
	).map((row) => {
		const usage: GenerationUsage = {};
		if (row.input_tokens !== null) usage.inputTokens = row.input_tokens;
		if (row.output_tokens !== null) usage.outputTokens = row.output_tokens;
		if (row.total_tokens !== null) usage.totalTokens = row.total_tokens;
		if (row.reasoning_tokens !== null) {
			usage.reasoningTokens = row.reasoning_tokens;
		}
		if (row.cached_input_tokens !== null) {
			usage.cachedInputTokens = row.cached_input_tokens;
		}
		if (row.cache_write_input_tokens !== null) {
			usage.cacheWriteInputTokens = row.cache_write_input_tokens;
		}
		return {
			kind: row.kind,
			startedAt: row.started_at,
			finishedAt: optional(row.finished_at),
			attempts: attempts
				.filter((attempt) => attempt.step === row.step)
				.map((attempt) => ({
					startedAt: attempt.started_at,
					finishedAt: optional(attempt.finished_at),
					status: optional(attempt.status),
					error: optional(attempt.error),
				})),
			usage: Object.keys(usage).length === 0 ? undefined : usage,
			...(row.provider_usage === null
				? {}
				: { providerUsage: JSON.parse(row.provider_usage) }),
			finishReason: optional(row.finish_reason),
			toolRuns: toolRuns
				.filter((run) => run.step === row.step)
				.map((run) => ({
					toolCallId: run.tool_call_id,
					toolName: run.tool_name,
					startedAt: run.started_at,
					finishedAt: optional(run.finished_at),
					isError: run.is_error === null ? undefined : run.is_error === 1,
				})),
		};
	});
}

// The raw data of a step in the tables that the migrations before
// DISCARD_STEPS leave.
function keptRaw(
	db: Db,
	generationId: string,
	step: number,
): { requestBody: string; responseChunks: ResponseChunk[] } | undefined {
	const requestBody = db.$client
		.prepare<[string, number], string>(
			"SELECT request_body FROM generation_raw WHERE generation_id = ? AND step = ?",
		)
		.pluck()
		.get(generationId, step);
	if (requestBody === undefined) return undefined;
	const rows = db.$client
		.prepare<[string, number], string>(
			"SELECT chunks FROM generation_raw_chunks WHERE generation_id = ? AND step = ? ORDER BY seq",
		)
		.pluck()
		.all(generationId, step);
	return {
		requestBody,
		responseChunks: rows.flatMap((chunks): ResponseChunk[] =>
			JSON.parse(chunks),
		),
	};
}

describe("tool steps migration", () => {
	it("keeps the raw data of existing generations as step 0", () => {
		const db = openMemoryDatabase({
			migrationsFolder: migrationsBefore(
				join(dir, "before"),
				"0003_tool_steps",
			),
		});
		try {
			db.$client.exec(`
				INSERT INTO conversations (id, created_at, updated_at) VALUES ('c1', 1, 1);
				INSERT INTO generations (id, conversation_id, purpose, provider, model_id,
					settings, provider_snapshot, input_message_ids, status, started_at, attempts)
				VALUES ('g1', 'c1', 'reply', 'p', 'm', '{"provider":"p","model":"m"}',
					'{"type":"openai"}', '[]', 'complete', 1, '[]');
				INSERT INTO generation_raw (generation_id, request_body, response_chunks)
				VALUES ('g1', '{"a":1}', '[{"t":0,"data":"x"}]');
			`);
			expect(hasPendingMigrations(db)).toBe(true);

			migrateKeepingSteps(db);

			expect(hasPendingMigrations(db, join(dir, "kept"))).toBe(false);
			expect(keptRaw(db, "g1", 0)).toEqual({
				requestBody: '{"a":1}',
				responseChunks: [{ t: 0, data: "x" }],
			});
			expect(getGeneration(db, "g1")?.status).toBe("complete");
			db.$client.exec(`
				INSERT INTO generation_steps (generation_id, step, started_at) VALUES ('g1', 1, 2);
				INSERT INTO generation_raw (generation_id, step, request_body) VALUES ('g1', 1, '{"b":2}');
			`);
			expect(keptRaw(db, "g1", 1)?.requestBody).toBe('{"b":2}');
			expect(keptRaw(db, "g1", 0)?.requestBody).toBe('{"a":1}');
		} finally {
			db.$client.close();
		}
	});
});

describe("response chunk migrations", () => {
	it("move the chunks of each step to a row of their own", () => {
		const db = openMemoryDatabase({
			migrationsFolder: migrationsBefore(
				join(dir, "before"),
				"0010_generation-raw-chunks",
			),
		});
		try {
			db.$client.exec(`
				INSERT INTO conversations (id, created_at, updated_at) VALUES ('c1', 1, 1);
				INSERT INTO generations (id, conversation_id, purpose, provider, model_id,
					settings, provider_snapshot, input_message_ids, status, started_at, attempts)
				VALUES
					('g1', 'c1', 'reply', 'p', 'm', '{}', '{}', '[]', 'complete', 1, '[]'),
					('g2', 'c1', 'reply', 'p', 'm', '{}', '{}', '[]', 'error', 2, '[]');
				INSERT INTO generation_raw (generation_id, step, request_body, response_chunks)
				VALUES
					('g1', 0, 'first', '[{"t":0,"data":"日本"},{"t":5,"data":"\\"y\\""}]'),
					('g1', 1, 'second', '[{"t":0,"data":"z"}]'),
					('g2', 0, 'failed', '[]');
			`);

			migrateKeepingSteps(db);

			expect(keptRaw(db, "g1", 0)).toEqual({
				requestBody: "first",
				responseChunks: [
					{ t: 0, data: "日本" },
					{ t: 5, data: '"y"' },
				],
			});
			expect(keptRaw(db, "g1", 1)).toEqual({
				requestBody: "second",
				responseChunks: [{ t: 0, data: "z" }],
			});
			expect(keptRaw(db, "g2", 0)).toEqual({
				requestBody: "failed",
				responseChunks: [],
			});
			expect(
				db.$client
					.prepare(
						"SELECT generation_id, step, seq FROM generation_raw_chunks ORDER BY generation_id, step",
					)
					.raw()
					.all(),
			).toEqual([
				["g1", 0, 0],
				["g1", 1, 0],
			]);
			expect(
				db.$client
					.prepare("SELECT name FROM pragma_table_info('generation_raw')")
					.pluck()
					.all(),
			).toEqual(["generation_id", "step", "request_body"]);
		} finally {
			db.$client.close();
		}
	});
});

describe("generation step migrations", () => {
	const text = (value: string) =>
		JSON.stringify([{ type: "text", text: value }]);
	const usage = {
		inputTokens: 1,
		outputTokens: 2,
		totalTokens: 3,
		reasoningTokens: 0,
		cachedInputTokens: 5,
		cacheWriteInputTokens: 6,
	};
	const providerUsage = {
		prompt_tokens: 1,
		details: { cached: 5, note: 'a "日本" b' },
	};
	// The usage as the generations recorded it before the steps had rows.
	const oldUsage = { ...usage, raw: providerUsage };
	const retried = [
		{ startedAt: 10, finishedAt: 11, status: 503, error: 'HTTP 503: "busy"' },
		{ startedAt: 12, finishedAt: 13, error: "network error" },
		{ startedAt: 14, finishedAt: 15, status: 200 },
	];
	const steps: GenerationStep[] = [
		{
			kind: "llm",
			startedAt: 10,
			finishedAt: 20,
			attempts: retried,
			usage,
			providerUsage,
			finishReason: "tool-calls",
			toolRuns: [
				{
					toolCallId: "call_1",
					toolName: "web_fetch",
					startedAt: 16,
					finishedAt: 18,
					isError: true,
				},
				{
					toolCallId: "call_2",
					toolName: "web_fetch",
					startedAt: 16,
					finishedAt: 19,
					isError: false,
				},
				{ toolCallId: "call_3", toolName: "kagi_search", startedAt: 17 },
			],
		},
		{
			kind: "llm",
			startedAt: 21,
			attempts: [{ startedAt: 22 }],
			usage: { inputTokens: 4, outputTokens: 5 },
			finishReason: "stop",
			toolRuns: [],
		},
		{ kind: "llm", startedAt: 23, attempts: [], toolRuns: [] },
	];
	const oldSteps = steps.map(({ providerUsage, ...step }) =>
		providerUsage === undefined
			? step
			: { ...step, usage: { ...step.usage, raw: providerUsage } },
	);

	type OldGeneration = {
		id: string;
		purpose?: string;
		status?: string;
		attempts?: unknown;
		steps?: unknown;
		usage?: unknown;
		finishReason?: string;
		errorCode?: string;
		output?: string;
		// The content of the reply.
		message?: string;
	};

	const json = (value: unknown) =>
		value === undefined ? null : JSON.stringify(value);

	function migrated(old: OldGeneration[]): Db {
		const db = openMemoryDatabase({
			migrationsFolder: migrationsBefore(
				join(dir, "before"),
				"0014_generation-steps",
			),
		});
		db.$client
			.prepare(
				"INSERT INTO conversations (id, created_at, updated_at) VALUES ('c1', 1, 1)",
			)
			.run();
		for (const g of old) {
			db.$client
				.prepare(
					`INSERT INTO generations (id, conversation_id, purpose, provider, model_id,
						settings, provider_snapshot, input_message_ids, status, started_at, finished_at,
						attempts, steps, usage, finish_reason, error, output)
					VALUES (?, 'c1', ?, 'p', 'm', '{}', '{}', '[]', ?, 100, ?, ?, ?, ?, ?, ?, ?)`,
				)
				.run(
					g.id,
					g.purpose ?? "reply",
					g.status ?? "complete",
					g.status === "running" ? null : 200,
					JSON.stringify(g.attempts ?? []),
					json(g.steps),
					json(g.usage),
					g.finishReason ?? null,
					g.errorCode === undefined
						? null
						: JSON.stringify({ code: g.errorCode, message: "failed" }),
					g.output ?? null,
				);
			if (g.message === undefined) continue;
			db.$client
				.prepare(
					"INSERT INTO messages (id, conversation_id, role, content, generation_id, created_at) VALUES (?, 'c1', 'assistant', ?, ?, 1)",
				)
				.run(`m-${g.id}`, g.message, g.id);
		}

		migrateKeepingSteps(db);

		expect(db.$client.pragma("foreign_key_check")).toEqual([]);
		return db;
	}

	it("move recorded steps to rows", () => {
		const db = migrated([
			{
				id: "steps",
				attempts: steps.flatMap((step) => step.attempts),
				steps: oldSteps,
				usage: { inputTokens: 5 },
				output: "[]",
			},
			{ id: "no-steps", status: "error", steps: [], output: "[]" },
			{ id: "running", status: "running", steps: oldSteps.slice(0, 1) },
		]);
		try {
			expect(keptSteps(db, "steps")).toEqual(steps);
			expect(keptSteps(db, "no-steps")).toEqual([]);
			expect(keptSteps(db, "running")).toEqual(steps.slice(0, 1));
			expect(
				db.$client
					.prepare(
						"SELECT g.id, (SELECT count(*) FROM generation_attempts a WHERE a.generation_id = g.id) FROM generations g ORDER BY g.id",
					)
					.raw()
					.all(),
			).toEqual([
				["no-steps", 0],
				["running", 3],
				["steps", 4],
			]);
			expect(
				db.$client
					.prepare("SELECT name FROM pragma_table_info('generations')")
					.pluck()
					.all(),
			).toEqual([
				"id",
				"conversation_id",
				"purpose",
				"preset_id",
				"provider",
				"model_id",
				"settings",
				"provider_snapshot",
				"input_message_ids",
				"status",
				"error",
				"started_at",
				"finished_at",
				"output",
				"tool_options",
				"project_context",
			]);
		} finally {
			db.$client.close();
		}
	});

	it("give generations without recorded steps a single one if they sent a request", () => {
		const db = migrated([
			{
				id: "retried",
				attempts: retried,
				usage: oldUsage,
				finishReason: "stop",
			},
			{
				id: "failed",
				status: "error",
				errorCode: "rate_limited",
				attempts: retried.slice(0, 1),
			},
			{ id: "unsent", status: "error", errorCode: "invalid_config" },
		]);
		try {
			expect(keptSteps(db, "retried")).toEqual([
				{
					kind: "llm",
					startedAt: 100,
					finishedAt: 200,
					attempts: retried,
					usage,
					providerUsage,
					finishReason: "stop",
					toolRuns: [],
				},
			]);
			expect(keptSteps(db, "failed")).toEqual([
				{
					kind: "llm",
					startedAt: 100,
					finishedAt: 200,
					attempts: retried.slice(0, 1),
					toolRuns: [],
				},
			]);
			expect(keptSteps(db, "unsent")).toEqual([]);
		} finally {
			db.$client.close();
		}
	});

	it("copy the message of old replies to their missing output", () => {
		const db = migrated([
			{ id: "complete", message: text("done") },
			{ id: "aborted", status: "aborted", message: text("half") },
			{
				id: "failed",
				status: "error",
				errorCode: "stream_error",
				message: "[]",
			},
			{ id: "recorded", output: text("output"), message: text("message") },
			{
				id: "interrupted",
				status: "error",
				errorCode: "interrupted",
				message: text("cut off"),
			},
			{
				id: "unsaved",
				status: "error",
				errorCode: "save_failed",
				message: text("flushed"),
			},
			{ id: "running", status: "running", message: text("so far") },
			{ id: "title", purpose: "title", attempts: retried },
			{ id: "orphan" },
		]);
		try {
			const outputs = db.$client
				.prepare<[], { id: string; output: string | null }>(
					"SELECT id, output FROM generations",
				)
				.all()
				.map((g) => [g.id, g.output === null ? null : JSON.parse(g.output)]);
			expect(Object.fromEntries(outputs)).toEqual({
				complete: [{ type: "text", text: "done" }],
				aborted: [{ type: "text", text: "half" }],
				failed: [],
				recorded: [{ type: "text", text: "output" }],
				interrupted: null,
				unsaved: null,
				running: null,
				title: null,
				orphan: null,
			});
		} finally {
			db.$client.close();
		}
	});
});

describe("raw data step migrations", () => {
	it("give the raw data without a step a step row and keep it all", () => {
		const db = openMemoryDatabase({
			migrationsFolder: migrationsBefore(
				join(dir, "before"),
				"0017_raw-data-steps",
			),
		});
		try {
			db.$client.exec(`
				INSERT INTO conversations (id, created_at, updated_at) VALUES ('c1', 1, 1);
				INSERT INTO generations (id, conversation_id, purpose, provider, model_id,
					settings, provider_snapshot, input_message_ids, status, started_at, finished_at)
				VALUES
					('g1', 'c1', 'reply', 'p', 'm', '{}', '{}', '[]', 'complete', 100, 200),
					('g2', 'c1', 'reply', 'p', 'm', '{}', '{}', '[]', 'running', 300, NULL);
				INSERT INTO generation_steps (generation_id, step, started_at, finished_at, finish_reason, input_tokens)
				VALUES ('g1', 0, 110, 150, 'tool-calls', 7);
				INSERT INTO generation_attempts (generation_id, step, attempt, started_at, finished_at, status)
				VALUES ('g1', 0, 0, 111, 149, 200);
				INSERT INTO generation_raw (generation_id, step, request_body)
				VALUES ('g1', 0, 'with step'), ('g1', 1, 'request only'), ('g2', 0, 'running');
				INSERT INTO generation_raw_chunks (generation_id, step, seq, chunks)
				VALUES
					('g1', 0, 0, '[{"t":0,"data":"a"}]'),
					('g1', 2, 0, '[{"t":0,"data":"b"}]'),
					('g1', 2, 1, '[{"t":1,"data":"c"}]'),
					('g2', 0, 0, '[{"t":0,"data":"d"}]');
			`);
			const rows = (table: string) =>
				db.$client
					.prepare(`SELECT * FROM ${table} ORDER BY generation_id, step`)
					.all();
			const rawBefore = rows("generation_raw");
			const chunksBefore = db.$client
				.prepare(
					"SELECT * FROM generation_raw_chunks ORDER BY generation_id, step, seq",
				)
				.all();

			migrateKeepingSteps(db);

			expect(db.$client.pragma("foreign_key_check")).toEqual([]);
			expect(rows("generation_raw")).toEqual(rawBefore);
			expect(
				db.$client
					.prepare(
						"SELECT * FROM generation_raw_chunks ORDER BY generation_id, step, seq",
					)
					.all(),
			).toEqual(chunksBefore);
			expect(
				db.$client
					.prepare(
						"SELECT generation_id, step, started_at, finished_at FROM generation_steps ORDER BY generation_id, step",
					)
					.raw()
					.all(),
			).toEqual([
				["g1", 0, 110, 150],
				["g1", 1, 100, 200],
				["g1", 2, 100, 200],
				["g2", 0, 300, null],
			]);
			expect(keptSteps(db, "g1")).toEqual([
				{
					kind: "llm",
					startedAt: 110,
					finishedAt: 150,
					finishReason: "tool-calls",
					usage: { inputTokens: 7 },
					attempts: [{ startedAt: 111, finishedAt: 149, status: 200 }],
					toolRuns: [],
				},
				{
					kind: "llm",
					startedAt: 100,
					finishedAt: 200,
					attempts: [],
					toolRuns: [],
				},
				{
					kind: "llm",
					startedAt: 100,
					finishedAt: 200,
					attempts: [],
					toolRuns: [],
				},
			]);
			expect(keptSteps(db, "g2")).toEqual([
				{ kind: "llm", startedAt: 300, attempts: [], toolRuns: [] },
			]);
		} finally {
			db.$client.close();
		}
	});
});

describe("generation step kind migration", () => {
	it("makes the existing steps LLM steps", () => {
		const db = openMemoryDatabase({
			migrationsFolder: migrationsBefore(
				join(dir, "before"),
				"0025_generation-step-kind",
			),
		});
		try {
			db.$client.exec(`
				INSERT INTO conversations (id, created_at, updated_at) VALUES ('c1', 1, 1);
				INSERT INTO generations (id, conversation_id, purpose, provider, model_id,
					settings, provider_snapshot, input_message_ids, status, started_at)
				VALUES ('g1', 'c1', 'reply', 'p', 'm', '{"provider":"p","model":"m"}',
					'{"type":"openai"}', '[]', 'complete', 1);
				INSERT INTO generation_steps (generation_id, step, started_at, finish_reason)
				VALUES ('g1', 0, 1, 'tool-calls'), ('g1', 1, 2, 'stop');
			`);

			migrateKeepingSteps(db);

			expect(
				keptSteps(db, "g1").map((step) => [step.kind, step.finishReason]),
			).toEqual([
				["llm", "tool-calls"],
				["llm", "stop"],
			]);
		} finally {
			db.$client.close();
		}
	});
});

describe("generation record migrations", () => {
	const recordTables = [
		"generation_llm_calls",
		"generation_requests",
		"generation_attempts",
		"generation_response_chunks",
		"generation_tool_runs",
	];

	it("discard the steps of existing generations, keep the generations and start the new records empty", () => {
		const db = openMemoryDatabase({
			migrationsFolder: migrationsBefore(join(dir, "before"), DISCARD_STEPS),
		});
		try {
			db.$client.exec(`
				INSERT INTO conversations (id, created_at, updated_at) VALUES ('c1', 1, 1);
				INSERT INTO generations (id, conversation_id, purpose, provider, model_id,
					settings, provider_snapshot, input_message_ids, status, started_at, finished_at, output)
				VALUES ('g1', 'c1', 'reply', 'p', 'm', '{"provider":"p","model":"m"}',
					'{"type":"openai"}', '[]', 'complete', 1, 9, '[{"type":"text","text":"hi"}]');
				INSERT INTO messages (id, conversation_id, role, content, generation_id, created_at)
				VALUES ('m1', 'c1', 'assistant', '[{"type":"text","text":"hi"}]', 'g1', 1);
				INSERT INTO generation_steps (generation_id, step, kind, started_at, input_tokens, finish_reason)
				VALUES ('g1', 0, 'prefetch', 1, NULL, NULL), ('g1', 1, 'llm', 2, 7, 'stop');
				INSERT INTO generation_tool_runs (generation_id, step, position, tool_call_id, tool_name, started_at)
				VALUES ('g1', 0, 0, 'app_1', 'web_fetch', 1);
				INSERT INTO generation_attempts (generation_id, step, attempt, started_at)
				VALUES ('g1', 1, 0, 2);
				INSERT INTO generation_raw (generation_id, step, request_body) VALUES ('g1', 1, '{}');
				INSERT INTO generation_raw_chunks (generation_id, step, seq, chunks)
				VALUES ('g1', 1, 0, '[{"t":0,"data":"x"}]');
			`);
			const generationBefore = getGeneration(db, "g1");

			migrateDatabase(db);

			expect(db.$client.pragma("foreign_key_check")).toEqual([]);
			expect(getGeneration(db, "g1")).toEqual(generationBefore);
			expect(
				db.$client
					.prepare("SELECT generation_id FROM messages WHERE id = 'm1'")
					.pluck()
					.get(),
			).toBe("g1");
			const count = (table: string) =>
				db.$client.prepare(`SELECT count(*) FROM ${table}`).pluck().get();
			for (const table of recordTables) expect(count(table)).toBe(0);
			for (const table of [
				"generation_steps",
				"generation_raw",
				"generation_raw_chunks",
			]) {
				expect(tableNamesOf(db)).not.toContain(table);
			}
			// The existing generation is one that ended before its first LLM call.
			expect(getLlmCalls(db, "g1")).toEqual([]);
			expect(getToolRuns(db, "g1")).toEqual([]);
			expect(withStepTotals(db, [{ id: "g1" }])).toEqual([
				{ id: "g1", usage: null, finishReason: null, elidedToolResults: 0 },
			]);

			saveTestLlmCall(db, "g1", 0, {
				startedAt: 2,
				attempts: [{ startedAt: 2 }],
			});
			saveRequestBody(db, "g1", { call: 0, requestBody: "{}" });
			appendResponseChunks(db, "g1", {
				call: 0,
				attempt: 0,
				seq: 0,
				chunks: [{ t: 0, data: "x" }],
			});
			saveTestToolRuns(db, "g1", [
				{
					call: null,
					toolCallId: "app_1",
					toolName: "web_fetch",
					startedAt: 1,
				},
				{ call: 0, toolCallId: "call_1", toolName: "web_fetch", startedAt: 3 },
			]);
			for (const table of recordTables) expect(count(table)).toBeGreaterThan(0);
			db.$client.prepare("DELETE FROM generations WHERE id = 'g1'").run();
			for (const table of recordTables) expect(count(table)).toBe(0);
		} finally {
			db.$client.close();
		}
	});
});
