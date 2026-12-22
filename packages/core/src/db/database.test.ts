import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
	GenerationAttempt,
	GenerationUsage,
	ResponseChunk,
} from "../shared/generation.ts";
import type { JsonValue } from "../shared/json-value.ts";
import {
	type Db,
	DEFAULT_MIGRATIONS_FOLDER,
	hasPendingMigrations,
	migrateDatabase,
	openDatabase,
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
import { updateStreamingMessage } from "./messages.ts";
import { getProject } from "./projects.ts";
import {
	migrationsBefore,
	readJournal,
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

function tableNames(file: string): string[] {
	const sqlite = new Database(file, { readonly: true });
	try {
		return sqlite
			.prepare(
				"SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
			)
			.pluck()
			.all()
			.map(String);
	} finally {
		sqlite.close();
	}
}

function tableNamesOf(db: Db): string[] {
	return db.$client
		.prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
		.pluck()
		.all()
		.map(String);
}

// Copies the shipped migrations and appends a synthetic one so that an
// existing database has something pending.
function migrationsWithExtra(target: string): string {
	mkdirSync(join(target, "meta"), { recursive: true });
	const journal = readJournal(DEFAULT_MIGRATIONS_FOLDER);
	for (const entry of journal.entries) {
		copyFileSync(
			join(DEFAULT_MIGRATIONS_FOLDER, `${entry.tag}.sql`),
			join(target, `${entry.tag}.sql`),
		);
	}
	const last = journal.entries.at(-1);
	if (last === undefined) throw new Error("no migrations shipped");
	const extra = {
		...last,
		idx: last.idx + 1,
		when: last.when + 1000,
		tag: "9999_extra",
	};
	writeFileSync(
		join(target, `${extra.tag}.sql`),
		"CREATE TABLE `extra` (`id` integer PRIMARY KEY);",
	);
	writeFileSync(
		join(target, "meta", "_journal.json"),
		JSON.stringify({ ...journal, entries: [...journal.entries, extra] }),
	);
	return target;
}

// Writes a migrations folder with the given SQL files, a millisecond apart.
function writeMigrations(target: string, files: string[]): string {
	mkdirSync(join(target, "meta"), { recursive: true });
	const entries = files.map((sql, idx) => {
		const tag = `000${idx}_test`;
		writeFileSync(join(target, `${tag}.sql`), sql);
		return { idx, version: "6", when: 1000 + idx, tag, breakpoints: true };
	});
	writeFileSync(
		join(target, "meta", "_journal.json"),
		JSON.stringify({ version: "7", dialect: "sqlite", entries }),
	);
	return target;
}

function statements(...sql: string[]): string {
	return sql.join("--> statement-breakpoint\n");
}

function appliedMigrations(db: Pick<Db, "$client">): unknown[] {
	return db.$client
		.prepare(
			"SELECT id, hash, created_at, typeof(created_at) AS type FROM __drizzle_migrations ORDER BY created_at",
		)
		.all();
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

describe("openDatabase", () => {
	it("creates db.sqlite in the data directory and applies migrations", () => {
		const dataDir = join(dir, "data");
		const opened = openDatabase({ dataDir });
		try {
			expect(opened.path).toBe(join(dataDir, "db.sqlite"));
			expect(opened.preMigrationBackup).toBeUndefined();
			expect(hasPendingMigrations(opened.db)).toBe(false);
			expect(opened.db.$client.pragma("journal_mode", { simple: true })).toBe(
				"wal",
			);
			expect(opened.db.$client.pragma("foreign_keys", { simple: true })).toBe(
				1,
			);
			// NORMAL: in WAL mode, a crash of the app loses nothing committed.
			expect(opened.db.$client.pragma("synchronous", { simple: true })).toBe(1);
		} finally {
			opened.close();
		}
		expect(tableNames(join(dataDir, "db.sqlite"))).toEqual(
			expect.arrayContaining([
				"blobs",
				"conversations",
				"generation_llm_calls",
				"generations",
				"messages",
			]),
		);
		expect(existsSync(join(dataDir, "backups"))).toBe(false);
	});

	it("does not back up when nothing is pending", () => {
		openDatabase({ dataDir: dir }).close();
		const reopened = openDatabase({ dataDir: dir });
		reopened.close();
		expect(reopened.preMigrationBackup).toBeUndefined();
		expect(existsSync(join(dir, "backups"))).toBe(false);
	});

	it("backs up an existing database before applying pending migrations", () => {
		const first = openDatabase({ dataDir: dir });
		first.db.$client
			.prepare(
				"INSERT INTO conversations (id, title, created_at, updated_at) VALUES ('c1', 'kept', 1, 1)",
			)
			.run();
		first.close();

		const migrationsFolder = migrationsWithExtra(join(dir, "migrations"));
		const now = Date.UTC(2026, 0, 2, 3, 4, 5, 6);
		const second = openDatabase({ dataDir: dir, migrationsFolder, now });
		second.close();

		const backup = second.preMigrationBackup;
		expect(backup).toBe(
			join(dir, "backups", "2026-01-02T03-04-05-006Z-pre-migration.sqlite"),
		);
		if (backup === undefined) throw new Error("unreachable");
		expect(tableNames(backup)).not.toContain("extra");
		const sqlite = new Database(backup, { readonly: true });
		expect(
			sqlite.prepare("SELECT title FROM conversations").pluck().get(),
		).toBe("kept");
		sqlite.close();
		expect(tableNames(join(dir, "db.sqlite"))).toContain("extra");

		const third = openDatabase({ dataDir: dir, migrationsFolder });
		third.close();
		expect(third.preMigrationBackup).toBeUndefined();
		expect(readdirSync(join(dir, "backups"))).toHaveLength(1);
	});

	it("does not back up a fresh database even when the file exists", () => {
		const sqlite = new Database(join(dir, "db.sqlite"));
		sqlite
			.prepare(
				"CREATE TABLE __drizzle_migrations (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at numeric)",
			)
			.run();
		sqlite.close();
		const opened = openDatabase({ dataDir: dir });
		opened.close();
		expect(opened.preMigrationBackup).toBeUndefined();
		expect(existsSync(join(dir, "backups"))).toBe(false);
	});
});

describe("backup", () => {
	it("writes a consistent copy into backups/ and returns its path", () => {
		const opened = openDatabase({ dataDir: dir });
		try {
			opened.db.$client
				.prepare(
					"INSERT INTO conversations (id, created_at, updated_at) VALUES ('c1', 1, 1)",
				)
				.run();
			const first = opened.backup();
			const second = opened.backup();
			expect(first).not.toBe(second);
			for (const path of [first, second]) {
				expect(path.startsWith(join(dir, "backups"))).toBe(true);
				expect(basename(path)).toMatch(/^\d{4}-\d{2}-\d{2}T[\d-]+Z.*\.sqlite$/);
				const sqlite = new Database(path, { readonly: true });
				expect(
					sqlite.prepare("SELECT count(*) FROM conversations").pluck().get(),
				).toBe(1);
				sqlite.close();
			}
		} finally {
			opened.close();
		}
	});
});

describe("openMemoryDatabase", () => {
	it("syncs less often than every commit", () => {
		const db = openMemoryDatabase();
		try {
			expect(db.$client.pragma("synchronous", { simple: true })).toBe(1);
		} finally {
			db.$client.close();
		}
	});

	it("applies migrations and enforces foreign keys", () => {
		const db = openMemoryDatabase();
		try {
			expect(hasPendingMigrations(db)).toBe(false);
			expect(() =>
				db.$client
					.prepare(
						"INSERT INTO messages (id, conversation_id, role, content, created_at) VALUES ('m', 'missing', 'user', '[]', 1)",
					)
					.run(),
			).toThrow(/FOREIGN KEY/);
		} finally {
			db.$client.close();
		}
	});
});

describe("migrateDatabase", () => {
	const PARENT_AND_CHILD = statements(
		"CREATE TABLE parent (id text PRIMARY KEY NOT NULL, old text);",
		"CREATE TABLE child (id text PRIMARY KEY NOT NULL, parent_id text NOT NULL REFERENCES parent(id) ON DELETE cascade);",
	);
	const REBUILD_PARENT = statements(
		"PRAGMA foreign_keys=OFF;",
		"CREATE TABLE __new_parent (id text PRIMARY KEY NOT NULL);",
		"INSERT INTO __new_parent (id) SELECT id FROM parent;",
		"DROP TABLE parent;",
		"ALTER TABLE __new_parent RENAME TO parent;",
		"PRAGMA foreign_keys=ON;",
	);

	let db: Db;

	beforeEach(() => {
		db = openMemoryDatabase({
			migrationsFolder: writeMigrations(join(dir, "before"), [
				PARENT_AND_CHILD,
			]),
		});
		db.$client.exec(`
			INSERT INTO parent (id, old) VALUES ('p1', 'a'), ('p2', 'b');
			INSERT INTO child (id, parent_id) VALUES ('c1', 'p1'), ('c2', 'p1'), ('c3', 'p2');
		`);
	});

	afterEach(() => {
		db.$client.close();
	});

	function migrateWith(...files: string[]): void {
		migrateDatabase(db, {
			migrationsFolder: writeMigrations(join(dir, "after"), [
				PARENT_AND_CHILD,
				...files,
			]),
		});
	}

	function snapshot() {
		return {
			schema: db.$client
				.prepare("SELECT name, sql FROM sqlite_master ORDER BY name")
				.all(),
			parents: db.$client.prepare("SELECT * FROM parent ORDER BY id").all(),
			children: db.$client.prepare("SELECT * FROM child ORDER BY id").all(),
			applied: appliedMigrations(db),
		};
	}

	function foreignKeys(): unknown {
		return db.$client.pragma("foreign_keys", { simple: true });
	}

	it("keeps the rows that reference a rebuilt table", () => {
		const before = snapshot();

		migrateWith(REBUILD_PARENT);

		const after = snapshot();
		expect(after.parents).toEqual([{ id: "p1" }, { id: "p2" }]);
		expect(after.children).toEqual(before.children);
		expect(after.applied).toHaveLength(2);
		expect(foreignKeys()).toBe(1);
		db.$client.prepare("DELETE FROM parent WHERE id = 'p1'").run();
		expect(snapshot().children).toEqual([{ id: "c3", parent_id: "p2" }]);
	});

	it("rolls back every migration when foreign key violations are left", () => {
		const before = snapshot();

		expect(() =>
			migrateWith(
				"CREATE TABLE extra (id integer PRIMARY KEY);",
				"DELETE FROM parent WHERE id = 'p1';",
			),
		).toThrow(/foreign key violations in: child \(2\)$/);

		expect(snapshot()).toEqual(before);
		expect(foreignKeys()).toBe(1);
	});

	it("rolls back every migration when a statement fails", () => {
		const before = snapshot();

		expect(() =>
			migrateWith(
				REBUILD_PARENT,
				statements(
					"CREATE TABLE extra (id integer PRIMARY KEY);",
					"INSERT INTO missing (id) VALUES (1);",
				),
			),
		).toThrow(/no such table: missing/);

		expect(snapshot()).toEqual(before);
		expect(foreignKeys()).toBe(1);
	});

	it("reclaims the space freed by the migrations", () => {
		db.$client
			.prepare("INSERT INTO parent (id, old) VALUES ('p3', ?)")
			.run("x".repeat(100_000));

		migrateWith(REBUILD_PARENT);

		expect(db.$client.pragma("freelist_count", { simple: true })).toBe(0);
	});
});

describe("databases migrated by drizzle", () => {
	it("are opened without applying their migrations again", () => {
		const sqlite = new Database(join(dir, "db.sqlite"));
		migrate(drizzle(sqlite), { migrationsFolder: DEFAULT_MIGRATIONS_FOLDER });
		const applied = appliedMigrations({ $client: sqlite });
		sqlite.close();
		expect(applied).toHaveLength(
			readJournal(DEFAULT_MIGRATIONS_FOLDER).entries.length,
		);

		const opened = openDatabase({ dataDir: dir });
		expect(opened.preMigrationBackup).toBeUndefined();
		expect(appliedMigrations(opened.db)).toEqual(applied);
		opened.close();

		const updated = openDatabase({
			dataDir: dir,
			migrationsFolder: migrationsWithExtra(join(dir, "migrations")),
		});
		const updatedApplied = appliedMigrations(updated.db);
		updated.close();
		expect(updatedApplied.slice(0, -1)).toEqual(applied);
		expect(updatedApplied).toHaveLength(applied.length + 1);
	});

	it("have the same migration records as the ones migrated here", () => {
		const sqlite = new Database(":memory:");
		migrate(drizzle(sqlite), { migrationsFolder: DEFAULT_MIGRATIONS_FOLDER });
		const db = openMemoryDatabase();
		try {
			expect(appliedMigrations(db)).toEqual(
				appliedMigrations({ $client: sqlite }),
			);
			const columns = "SELECT * FROM pragma_table_info('__drizzle_migrations')";
			expect(db.$client.prepare(columns).all()).toEqual(
				sqlite.prepare(columns).all(),
			);
		} finally {
			db.$client.close();
			sqlite.close();
		}
	});
});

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

describe("search index migrations", () => {
	it("index the titles and messages that existed before them", () => {
		const db = openMemoryDatabase({
			migrationsFolder: migrationsBefore(
				join(dir, "before"),
				"0008_search-documents",
			),
		});
		try {
			db.$client.exec(`
				INSERT INTO conversations (id, title, created_at, updated_at)
				VALUES ('c1', '既存の会話タイトル', 1, 1), ('c2', NULL, 2, 2);
				INSERT INTO messages (id, conversation_id, role, content, status, created_at)
				VALUES
					('m1', 'c1', 'user', '[{"type":"text","text":"first line"},{"type":"reasoning","text":"thought"},{"type":"text","text":"second line"}]', 'complete', 1),
					('m2', 'c2', 'assistant', '[{"type":"text","text":"日本語の本文です"}]', 'complete', 2),
					('m3', 'c2', 'assistant', '[]', 'complete', 3);
			`);

			migrateDatabase(db);

			expect(
				db.$client
					.prepare(
						"SELECT conversation_id, message_id, body FROM search_documents ORDER BY conversation_id, message_id",
					)
					.raw()
					.all(),
			).toEqual([
				["c1", null, "既存の会話タイトル"],
				["c1", "m1", "first line\nsecond line"],
				["c2", "m2", "日本語の本文です"],
				["c2", "m3", ""],
			]);
			const match = (phrase: string) =>
				db.$client
					.prepare(
						"SELECT coalesce(d.message_id, d.conversation_id) FROM search_fts JOIN search_documents d ON d.id = search_fts.rowid WHERE search_fts MATCH ? ORDER BY d.id",
					)
					.pluck()
					.all(`"${phrase}"`);
			expect(match("会話タイトル")).toEqual(["c1"]);
			expect(match("second line")).toEqual(["m1"]);
			expect(match("本文です")).toEqual(["m2"]);
			expect(match("thought")).toEqual([]);
			db.$client
				.prepare(
					"INSERT INTO search_fts(search_fts, rank) VALUES ('integrity-check', 1)",
				)
				.run();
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

describe("message status migration", () => {
	it("leaves the search index following the messages' content", () => {
		const db = openMemoryDatabase({
			migrationsFolder: migrationsBefore(
				join(dir, "before"),
				"0013_message-status-from-generation",
			),
		});
		try {
			db.$client.exec(`
				INSERT INTO conversations (id, created_at, updated_at) VALUES ('c1', 1, 1);
				INSERT INTO generations (id, conversation_id, purpose, provider, model_id,
					settings, provider_snapshot, input_message_ids, status, started_at, attempts)
				VALUES ('g1', 'c1', 'reply', 'p', 'm', '{}', '{}', '[]', 'running', 1, '[]');
				INSERT INTO messages (id, conversation_id, parent_id, role, content, status, generation_id, created_at)
				VALUES
					('m1', 'c1', NULL, 'user', '[{"type":"text","text":"the question"}]', 'complete', NULL, 1),
					('m2', 'c1', 'm1', 'assistant', '[{"type":"text","text":"old answer"}]', 'streaming', 'g1', 2);
			`);
			const triggers = () =>
				db.$client
					.prepare<[], { name: string; sql: string }>(
						"SELECT name, sql FROM sqlite_master WHERE type = 'trigger' ORDER BY name",
					)
					.all();
			const match = (phrase: string) =>
				db.$client
					.prepare(
						"SELECT d.message_id FROM search_fts JOIN search_documents d ON d.id = search_fts.rowid WHERE search_fts MATCH ? ORDER BY d.id",
					)
					.pluck()
					.all(`"${phrase}"`);
			const triggersBefore = triggers();
			expect(triggersBefore).not.toEqual([]);

			migrateDatabase(db);

			expect(
				db.$client
					.prepare("SELECT name FROM pragma_table_info('messages')")
					.pluck()
					.all(),
			).not.toContain("status");
			const names = new Set(triggersBefore.map((t) => t.name));
			expect(triggers().filter((t) => names.has(t.name))).toEqual(
				triggersBefore,
			);
			expect(match("the question")).toEqual(["m1"]);
			expect(match("old answer")).toEqual(["m2"]);

			updateStreamingMessage(db, "m2", {
				content: [{ type: "text", text: "new reply" }],
			});
			expect(match("old answer")).toEqual([]);
			expect(match("new reply")).toEqual(["m2"]);
			db.$client
				.prepare(
					"INSERT INTO search_fts(search_fts, rank) VALUES ('integrity-check', 1)",
				)
				.run();
		} finally {
			db.$client.close();
		}
	});
});

describe("generation tool options migration", () => {
	it("leaves the tool options of existing generations null", () => {
		const db = openMemoryDatabase({
			migrationsFolder: migrationsBefore(
				join(dir, "before"),
				"0019_generation-tool-options",
			),
		});
		try {
			db.$client.exec(`
				INSERT INTO conversations (id, created_at, updated_at) VALUES ('c1', 1, 1);
				INSERT INTO generations (id, conversation_id, purpose, provider, model_id,
					settings, provider_snapshot, input_message_ids, status, started_at)
				VALUES ('g1', 'c1', 'reply', 'p', 'm',
					'{"provider":"p","model":"m","tools":{"web_fetch":{}}}',
					'{"type":"openai"}', '[]', 'complete', 1);
			`);

			migrateDatabase(db);

			expect(getGeneration(db, "g1")).toMatchObject({
				settings: { tools: { web_fetch: {} } },
				toolOptions: null,
			});
		} finally {
			db.$client.close();
		}
	});
});

describe("project migrations", () => {
	it("leave existing conversations out of projects and keep their search index", () => {
		const db = openMemoryDatabase({
			migrationsFolder: migrationsBefore(join(dir, "before"), "0020_projects"),
		});
		try {
			db.$client.exec(`
				INSERT INTO conversations (id, title, created_at, updated_at, deleted_at)
				VALUES ('c1', 'old title', 1, 1, NULL), ('c2', NULL, 2, 2, 5);
				INSERT INTO messages (id, conversation_id, role, content, created_at)
				VALUES ('m1', 'c1', 'user', '[{"type":"text","text":"the question"}]', 1);
				INSERT INTO generations (id, conversation_id, purpose, provider, model_id,
					settings, provider_snapshot, input_message_ids, status, started_at)
				VALUES ('g1', 'c1', 'reply', 'p', 'm', '{"provider":"p","model":"m"}',
					'{"type":"openai"}', '[]', 'complete', 1);
			`);
			const triggers = () =>
				db.$client
					.prepare<[], { name: string; sql: string }>(
						"SELECT name, sql FROM sqlite_master WHERE type = 'trigger' ORDER BY name",
					)
					.all();
			const match = (phrase: string) =>
				db.$client
					.prepare(
						"SELECT coalesce(d.message_id, d.conversation_id) FROM search_fts JOIN search_documents d ON d.id = search_fts.rowid WHERE search_fts MATCH ? ORDER BY d.id",
					)
					.pluck()
					.all(`"${phrase}"`);
			const triggersBefore = triggers();

			migrateDatabase(db);

			expect(
				db.$client
					.prepare("SELECT id, project_id FROM conversations ORDER BY id")
					.raw()
					.all(),
			).toEqual([
				["c1", null],
				["c2", null],
			]);
			expect(
				db.$client
					.prepare(
						'SELECT "table", "from", on_delete FROM pragma_foreign_key_list(\'conversations\') ORDER BY "from"',
					)
					.raw()
					.all(),
			).toEqual([
				["messages", "active_leaf_id", "SET NULL"],
				["projects", "project_id", "SET NULL"],
			]);
			expect(getGeneration(db, "g1")?.projectContext).toBeNull();
			const names = new Set(triggersBefore.map((t) => t.name));
			expect(triggers().filter((t) => names.has(t.name))).toEqual(
				triggersBefore,
			);
			expect(match("old title")).toEqual(["c1"]);
			expect(match("the question")).toEqual(["m1"]);

			db.$client.exec(`
				UPDATE conversations SET title = 'new title' WHERE id = 'c1';
				UPDATE conversations SET title = 'second title' WHERE id = 'c2';
			`);
			expect(match("old title")).toEqual([]);
			expect(match("new title")).toEqual(["c1"]);
			expect(match("second title")).toEqual(["c2"]);
			db.$client.exec("DELETE FROM conversations WHERE id = 'c2'");
			expect(match("second title")).toEqual([]);
			db.$client
				.prepare(
					"INSERT INTO search_fts(search_fts, rank) VALUES ('integrity-check', 1)",
				)
				.run();
		} finally {
			db.$client.close();
		}
	});
});

describe("project trash migration", () => {
	it("leaves existing projects and conversations out of the trash", () => {
		const db = openMemoryDatabase({
			migrationsFolder: migrationsBefore(
				join(dir, "before"),
				"0024_project-trash",
			),
		});
		try {
			db.$client.exec(`
				INSERT INTO projects (id, name, created_at, updated_at)
				VALUES ('p1', 'Project', 1, 1);
				INSERT INTO conversations (id, created_at, updated_at, deleted_at, project_id)
				VALUES ('c1', 1, 1, NULL, 'p1'), ('c2', 2, 2, 5, 'p1'), ('c3', 3, 3, NULL, NULL);
			`);

			migrateDatabase(db);

			expect(
				db.$client
					.prepare(
						"SELECT id, deleted_at, deleted_with_project FROM conversations ORDER BY id",
					)
					.raw()
					.all(),
			).toEqual([
				["c1", null, 0],
				["c2", 5, 0],
				["c3", null, 0],
			]);
			expect(getProject(db, "p1")).toMatchObject({
				deletedAt: null,
				conversationCount: 1,
			});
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
				{ id: "g1", usage: null, finishReason: null },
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
