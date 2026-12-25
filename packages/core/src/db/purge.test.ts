import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	createConversation,
	getConversation,
	softDeleteConversation,
} from "./conversations.ts";
import { type Db, openMemoryDatabase } from "./database.ts";
import { RepositoryError } from "./errors.ts";
import { appendResponseChunks, saveRequestBody } from "./generation-records.ts";
import { createGeneration, updateGeneration } from "./generations.ts";
import { addMessage } from "./messages.ts";
import { purgeConversation } from "./purge.ts";
import { saveTestLlmCall, saveTestToolRuns } from "./test-helpers.ts";

let db: Db;

beforeEach(() => {
	db = openMemoryDatabase();
});

afterEach(() => {
	db.$client.close();
});

const settings = { provider: "openai", model: "gpt-x" };

const TABLES = [
	"messages",
	"generations",
	"generation_llm_calls",
	"generation_requests",
	"generation_attempts",
	"generation_response_chunks",
	"generation_tool_runs",
	"search_documents",
] as const;

function count(table: string, conversationId?: string): number {
	const where =
		conversationId === undefined
			? ""
			: table.startsWith("generation_")
				? ` WHERE generation_id IN (SELECT id FROM generations WHERE conversation_id = '${conversationId}')`
				: ` WHERE conversation_id = '${conversationId}'`;
	const row = db.$client
		.prepare(`SELECT count(*) AS n FROM ${table}${where}`)
		.get();
	return typeof row === "object" && row !== null && "n" in row
		? Number(row.n)
		: Number.NaN;
}

// A titled conversation with a question, a reply recorded in two LLM calls
// (with attempts, raw data and tool runs) and a title generation.
function seedConversation(word: string): string {
	const conversation = createConversation(db, { title: `Title ${word}` });
	const question = addMessage(db, {
		conversationId: conversation.id,
		parentId: null,
		role: "user",
		content: [{ type: "text", text: `Question ${word}` }],
	});
	for (const purpose of ["reply", "title"] as const) {
		const generation = createGeneration(db, {
			conversationId: conversation.id,
			purpose,
			settings,
			providerSnapshot: { type: "openai" },
			inputMessageIds: [question.id],
		});
		for (const call of [0, 1]) {
			saveTestLlmCall(db, generation.id, call, {
				startedAt: call,
				finishedAt: call + 1,
				attempts: [{ startedAt: call, finishedAt: call + 1, status: 200 }],
			});
			saveRequestBody(db, generation.id, { call, requestBody: "{}" });
			appendResponseChunks(db, generation.id, {
				call,
				attempt: 0,
				seq: 0,
				chunks: [{ t: 0, data: "chunk" }],
			});
		}
		saveTestToolRuns(db, generation.id, [
			{ call: null, toolCallId: "app_1", toolName: "echo", startedAt: 0 },
			{ call: 0, toolCallId: "call_1", toolName: "echo", startedAt: 1 },
		]);
		updateGeneration(db, generation.id, {
			status: "complete",
			finishedAt: 10,
		});
		if (purpose === "reply") {
			addMessage(db, {
				conversationId: conversation.id,
				parentId: question.id,
				role: "assistant",
				content: [{ type: "text", text: `Answer ${word}` }],
				generationId: generation.id,
			});
		}
	}
	return conversation.id;
}

function ftsHits(term: string): number {
	const row = db.$client
		.prepare("SELECT count(*) AS n FROM search_fts WHERE search_fts MATCH ?")
		.get(term);
	return typeof row === "object" && row !== null && "n" in row
		? Number(row.n)
		: Number.NaN;
}

describe("purgeConversation", () => {
	it("deletes the conversation's rows and leaves other conversations alone", () => {
		const purged = seedConversation("purged");
		const kept = seedConversation("kept");
		softDeleteConversation(db, purged);
		softDeleteConversation(db, kept);
		const before = Object.fromEntries(TABLES.map((t) => [t, count(t, kept)]));
		for (const table of TABLES) expect(count(table, purged)).toBeGreaterThan(0);
		expect(ftsHits("purged")).toBe(3);

		const generationIds = purgeConversation(db, purged);

		expect(generationIds).toHaveLength(2);
		expect(getConversation(db, purged)).toBeUndefined();
		for (const table of TABLES) expect(count(table, purged)).toBe(0);
		expect(Object.fromEntries(TABLES.map((t) => [t, count(t, kept)]))).toEqual(
			before,
		);
		for (const table of TABLES) expect(count(table)).toBe(before[table]);
		expect(ftsHits("purged")).toBe(0);
		expect(ftsHits("kept")).toBe(3);
		expect(db.$client.pragma("foreign_key_check")).toEqual([]);
		db.run(sql`INSERT INTO search_fts(search_fts) VALUES ('integrity-check')`);
	});

	it("deletes a conversation with a chain of 1500 messages", {
		timeout: 15_000,
	}, () => {
		const { id } = createConversation(db);
		let parentId: string | null = null;
		for (let i = 0; i < 1500; i++) {
			parentId = addMessage(db, {
				conversationId: id,
				parentId,
				role: i % 2 === 0 ? "user" : "assistant",
				content: [{ type: "text", text: `Message ${i}` }],
			}).id;
		}
		softDeleteConversation(db, id);

		purgeConversation(db, id);

		expect(getConversation(db, id)).toBeUndefined();
		expect(count("messages")).toBe(0);
		expect(count("search_documents")).toBe(0);
		expect(db.$client.pragma("foreign_key_check")).toEqual([]);
	});

	it("refuses conversations out of the trash and unknown ones", () => {
		const id = seedConversation("active");
		expect(() => purgeConversation(db, id)).toThrow(
			expect.objectContaining({
				constructor: RepositoryError,
				code: "not_deleted",
			}),
		);
		expect(count("messages", id)).toBe(2);
		expect(() => purgeConversation(db, "missing")).toThrow(
			expect.objectContaining({ code: "not_found" }),
		);
	});
});
