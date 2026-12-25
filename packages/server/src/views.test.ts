import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createConversation } from "@caw/core";
import {
	addMessage,
	createGeneration,
	migrateDatabase,
	migrationsBefore,
	openMemoryDatabase,
} from "@caw/core/testing";
import { ConversationDetailSchema } from "@caw/shared";
import { afterEach, describe, expect, it } from "vitest";
import {
	createTestContext,
	expectJson,
	type TestContext,
} from "./test-helpers.ts";

let t: TestContext;

afterEach(async () => {
	await t.close();
});

function getConversation(id: string) {
	return expectJson(
		t.request(`/api/conversations/${id}`),
		200,
		ConversationDetailSchema,
	);
}

describe("messages", () => {
	it("carry the state of their generation, or no generation", async () => {
		t = createTestContext();
		const conversationId = createConversation(t.db).id;
		const user = addMessage(t.db, {
			conversationId,
			parentId: null,
			role: "user",
			content: [{ type: "text", text: "hi" }],
			now: 1,
		});
		const statuses = ["running", "complete", "error", "aborted"] as const;
		for (const [index, status] of statuses.entries()) {
			const generation = createGeneration(t.db, {
				conversationId,
				purpose: "reply",
				settings: { provider: "mock", model: "m" },
				providerSnapshot: { type: "openai" },
				inputMessageIds: [user.id],
				status,
			});
			addMessage(t.db, {
				conversationId,
				parentId: user.id,
				role: "assistant",
				content: [],
				generationId: generation.id,
				now: 10 + index,
			});
		}
		addMessage(t.db, {
			conversationId,
			parentId: user.id,
			role: "assistant",
			content: [{ type: "text", text: "by hand" }],
			now: 20,
		});

		const { messages } = await getConversation(conversationId);
		expect(messages.map((m) => [m.role, m.generation?.status ?? null])).toEqual(
			[
				["user", null],
				["assistant", "running"],
				["assistant", "complete"],
				["assistant", "error"],
				["assistant", "aborted"],
				["assistant", null],
			],
		);
	});
});

describe("conversations recorded when messages had their own status", () => {
	type OldRow = {
		id: string;
		conversation_id: string;
		parent_id: string | null;
		role: string;
		content: string;
		generation_id: string | null;
		created_at: number;
		aside: string | null;
		provider: string;
		model_id: string;
		generation_status: string;
		usage: string | null;
		finish_reason: string | null;
		error: string | null;
	};

	const parse = (json: string | null): unknown =>
		json === null ? null : JSON.parse(json);

	it("are returned unchanged after the migration", async () => {
		const dir = mkdtempSync(join(tmpdir(), "caw-views-"));
		const db = openMemoryDatabase({
			migrationsFolder: migrationsBefore(
				dir,
				"0013_message-status-from-generation",
			),
		});
		rmSync(dir, { recursive: true, force: true });
		t = createTestContext({ db });
		db.$client.exec(`
			INSERT INTO conversations (id, title, created_at, updated_at) VALUES ('c1', 'Old', 1, 9);
			INSERT INTO generations (id, conversation_id, purpose, provider, model_id, settings,
				provider_snapshot, input_message_ids, status, usage, finish_reason, error,
				started_at, finished_at, attempts, output)
			VALUES
				('g1', 'c1', 'reply', 'p', 'm', '{}', '{}', '["m1"]', 'complete',
					'{"inputTokens":3,"outputTokens":4}', 'stop', NULL, 2, 3,
					'[{"startedAt":2,"finishedAt":3,"status":200}]', '[{"type":"text","text":"done"}]'),
				('g2', 'c1', 'reply', 'p', 'm', '{}', '{}', '["m1"]', 'error',
					NULL, NULL, '{"code":"rate_limited","message":"Too many","status":429}', 3, 4,
					'[{"startedAt":3,"finishedAt":4,"status":429}]', '[]'),
				('g3', 'c1', 'reply', 'q', 'n', '{}', '{}', '["m1"]', 'aborted',
					NULL, NULL, NULL, 4, 5,
					'[{"startedAt":4,"finishedAt":5}]', '[{"type":"text","text":"half"}]'),
				('g4', 'c1', 'title', 'p', 'm', '{}', '{}', '["m1","m2"]', 'complete',
					NULL, 'stop', NULL, 5, 6,
					'[{"startedAt":5,"finishedAt":6,"status":200}]', '[{"type":"text","text":"Old"}]'),
				('g5', 'c1', 'reply', 'p', 'm', '{}', '{}', '["m1"]', 'running',
					NULL, NULL, NULL, 7, NULL, '[]', NULL);
			INSERT INTO messages (id, conversation_id, parent_id, role, content, status, generation_id, created_at, aside)
			VALUES
				('m1', 'c1', NULL, 'user', '[{"type":"text","text":"question"}]', 'complete', NULL, 1, NULL),
				('m2', 'c1', 'm1', 'assistant', '[{"type":"text","text":"done"}]', 'complete', 'g1', 2, NULL),
				('m3', 'c1', 'm1', 'assistant', '[]', 'error', 'g2', 3, NULL),
				('m4', 'c1', 'm1', 'assistant', '[{"type":"text","text":"half"}]', 'aborted', 'g3', 4, NULL),
				('m5', 'c1', 'm1', 'assistant', '[{"type":"text","text":"by hand"}]', 'complete', NULL, 5, NULL),
				('m6', 'c1', 'm2', 'user', '[{"type":"text","text":"aside"}]', 'complete', NULL, 6, '{"quote":"done"}'),
				('m7', 'c1', 'm1', 'assistant', '[]', 'streaming', 'g5', 7, NULL);
			UPDATE conversations SET active_leaf_id = 'm2' WHERE id = 'c1';
		`);
		const before = db.$client
			.prepare<[], OldRow>(
				`SELECT m.*, g.provider, g.model_id, g.status AS generation_status,
					g.usage, g.finish_reason, g.error
				FROM messages m LEFT JOIN generations g ON g.id = m.generation_id
				ORDER BY m.created_at`,
			)
			.all()
			.map((row) => ({
				id: row.id,
				conversationId: row.conversation_id,
				parentId: row.parent_id,
				role: row.role,
				content: parse(row.content),
				createdAt: row.created_at,
				aside: parse(row.aside),
				importedModel: null,
				generation:
					row.generation_id === null
						? null
						: {
								id: row.generation_id,
								provider: row.provider,
								model: row.model_id,
								status: row.generation_status,
								usage: parse(row.usage),
								finishReason: row.finish_reason,
								error: parse(row.error),
							},
			}));
		expect(before.map((m) => m.generation?.status ?? null)).toEqual([
			null,
			"complete",
			"error",
			"aborted",
			null,
			null,
			"running",
		]);

		migrateDatabase(db);

		// The usage and finish reason of old generations, recorded with their
		// steps, are discarded by the migrations.
		const { messages, ...conversation } = await getConversation("c1");
		expect(messages).toEqual(
			before.map((message) => ({
				...message,
				generation:
					message.generation === null
						? null
						: {
								...message.generation,
								usage: null,
								finishReason: null,
								elidedToolResults: 0,
							},
			})),
		);
		expect(before[1]?.generation).toMatchObject({
			usage: { inputTokens: 3, outputTokens: 4 },
			finishReason: "stop",
		});
		expect(conversation).toEqual({
			id: "c1",
			title: "Old",
			createdAt: 1,
			updatedAt: 9,
			deletedAt: null,
			projectId: null,
			source: null,
			running: true,
			unseenResult: null,
			activeLeafId: "m2",
			defaultSettings: null,
		});
	});
});
