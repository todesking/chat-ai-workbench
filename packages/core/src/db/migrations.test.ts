import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrateDatabase, openMemoryDatabase } from "./database.ts";
import { getLlmCalls } from "./generation-records.ts";
import { getGeneration, getMessageGenerations } from "./generations.ts";
import { updateStreamingMessage } from "./messages.ts";
import { requireProject } from "./projects.ts";
import { migrationsBefore } from "./test-helpers.ts";

let dir: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "caw-db-"));
});

afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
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
			expect(requireProject(db, "p1")).toMatchObject({
				deletedAt: null,
				conversationCount: 1,
			});
		} finally {
			db.$client.close();
		}
	});
});

describe("elided tool results migration", () => {
	it("counts none for the existing LLM calls", () => {
		const db = openMemoryDatabase({
			migrationsFolder: migrationsBefore(
				join(dir, "before"),
				"0031_elided-tool-results",
			),
		});
		try {
			db.$client.exec(`
				INSERT INTO conversations (id, created_at, updated_at) VALUES ('c1', 1, 1);
				INSERT INTO generations (id, conversation_id, purpose, provider, model_id,
					settings, provider_snapshot, input_message_ids, status, started_at)
				VALUES ('g1', 'c1', 'reply', 'p', 'm', '{"provider":"p","model":"m"}',
					'{"type":"openai"}', '[]', 'complete', 1);
				INSERT INTO generation_llm_calls (generation_id, call, started_at, finish_reason, output_start, context)
				VALUES ('g1', 0, 1, 'stop', 0, '{"system":[],"tools":[],"messages":[]}');
			`);

			migrateDatabase(db);

			expect(getLlmCalls(db, "g1")).toMatchObject([
				{ finishReason: "stop", elidedToolResults: 0 },
			]);
			expect(getMessageGenerations(db, ["g1"])).toMatchObject([
				{ finishReason: "stop", elidedToolResults: 0 },
			]);
		} finally {
			db.$client.close();
		}
	});
});
