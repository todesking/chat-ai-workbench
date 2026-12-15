import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { MessageContent } from "../shared/content.ts";
import { createConversation, updateConversation } from "./conversations.ts";
import { type Db, openMemoryDatabase } from "./database.ts";
import { createGeneration } from "./generations.ts";
import { addMessage, updateStreamingMessage } from "./messages.ts";
import { searchDocuments } from "./schema.ts";

let db: Db;

beforeEach(() => {
	db = openMemoryDatabase();
});

afterEach(() => {
	db.$client.close();
});

function documents() {
	return db
		.select({
			conversationId: searchDocuments.conversationId,
			messageId: searchDocuments.messageId,
			body: searchDocuments.body,
		})
		.from(searchDocuments)
		.orderBy(searchDocuments.id)
		.all();
}

// Counts the index's rows after checking that it agrees with search_documents.
function ftsCount(): number {
	db.$client
		.prepare(
			"INSERT INTO search_fts(search_fts, rank) VALUES ('integrity-check', 1)",
		)
		.run();
	return Number(
		db.$client.prepare("SELECT count(*) FROM search_fts").pluck().get(),
	);
}

// The documents matching the phrase, as "<message id or title:conversation id>".
function match(phrase: string): string[] {
	return db.$client
		.prepare(
			`SELECT coalesce(d.message_id, 'title:' || d.conversation_id) AS hit
			FROM search_fts JOIN search_documents d ON d.id = search_fts.rowid
			WHERE search_fts MATCH ? ORDER BY d.id`,
		)
		.pluck()
		.all(`"${phrase.replaceAll('"', '""')}"`)
		.map(String);
}

function add(
	conversationId: string,
	content: MessageContent,
	generationId?: string,
) {
	return addMessage(db, {
		conversationId,
		parentId: null,
		role: "assistant",
		content,
		generationId,
		now: 10,
	});
}

describe("message documents", () => {
	it("indexes the text parts joined by newlines, leaving other parts out", () => {
		const c = createConversation(db, { now: 1 });
		const m = add(c.id, [
			{ type: "reasoning", text: "hidden reasoning words" },
			{ type: "text", text: "first paragraph" },
			{
				type: "tool-call",
				toolCallId: "call1",
				toolName: "web_fetch",
				input: { type: "text", text: "tool input words" },
			},
			{
				type: "tool-result",
				toolCallId: "call1",
				toolName: "web_fetch",
				isError: false,
				output: { text: "tool output words" },
			},
			{ type: "text", text: "second paragraph" },
		]);
		expect(documents()).toEqual([
			{
				conversationId: c.id,
				messageId: m.id,
				body: "first paragraph\nsecond paragraph",
			},
		]);
		expect(match("first paragraph")).toEqual([m.id]);
		expect(match("paragraph\nsecond")).toEqual([m.id]);
		expect(match("reasoning")).toEqual([]);
		expect(match("tool input")).toEqual([]);
		expect(match("tool output")).toEqual([]);
	});

	it("gives a message without text parts an empty body", () => {
		const c = createConversation(db, { now: 1 });
		const m = add(c.id, [
			{
				type: "tool-call",
				toolCallId: "call1",
				toolName: "web_fetch",
				input: {},
			},
		]);
		expect(documents()).toEqual([
			{ conversationId: c.id, messageId: m.id, body: "" },
		]);
	});

	it("keeps the parts' order however many there are", () => {
		const c = createConversation(db, { now: 1 });
		const texts = Array.from({ length: 12 }, (_, i) => `part ${i}`);
		add(
			c.id,
			texts.map((text) => ({ type: "text", text })),
		);
		expect(documents()[0]?.body).toBe(texts.join("\n"));
	});

	it("follows updateStreamingMessage", () => {
		const c = createConversation(db, { now: 1 });
		const generation = createGeneration(db, {
			conversationId: c.id,
			purpose: "reply",
			settings: { provider: "p", model: "m" },
			providerSnapshot: { type: "openai" },
			inputMessageIds: [],
		});
		const m = add(c.id, [], generation.id);
		expect(match("hello")).toEqual([]);
		updateStreamingMessage(db, m.id, {
			content: [{ type: "text", text: "hello world" }],
		});
		expect(match("hello")).toEqual([m.id]);
		updateStreamingMessage(db, m.id, {
			content: [{ type: "text", text: "goodbye moon" }],
		});
		expect(match("hello")).toEqual([]);
		expect(match("world")).toEqual([]);
		expect(match("goodbye moon")).toEqual([m.id]);
		expect(documents()).toHaveLength(1);
		expect(ftsCount()).toBe(1);
	});

	it("drops the row of a deleted message", () => {
		const c = createConversation(db, { now: 1 });
		const kept = add(c.id, [{ type: "text", text: "kept text" }]);
		const gone = add(c.id, [{ type: "text", text: "gone text" }]);
		db.$client.prepare("DELETE FROM messages WHERE id = ?").run(gone.id);
		expect(documents().map((d) => d.messageId)).toEqual([kept.id]);
		expect(match("text")).toEqual([kept.id]);
	});

	it("matches Japanese substrings of three or more characters", () => {
		const c = createConversation(db, { now: 1 });
		const m = add(c.id, [
			{ type: "text", text: "全文検索のインデックスを作成する" },
		]);
		expect(match("全文検索")).toEqual([m.id]);
		expect(match("インデックス")).toEqual([m.id]);
		expect(match("検索の")).toEqual([m.id]);
		expect(match("作成する")).toEqual([m.id]);
		expect(match("検索を")).toEqual([]);
	});

	it("matches ASCII letters case-insensitively", () => {
		const c = createConversation(db, { now: 1 });
		const m = add(c.id, [{ type: "text", text: "SQLite FTS5" }]);
		expect(match("sqlite fts5")).toEqual([m.id]);
	});
});

describe("title documents", () => {
	it("indexes a title given at creation", () => {
		const c = createConversation(db, { title: "旅行の計画", now: 1 });
		expect(documents()).toEqual([
			{ conversationId: c.id, messageId: null, body: "旅行の計画" },
		]);
		expect(match("旅行の")).toEqual([`title:${c.id}`]);
	});

	it("has no row while the title is null", () => {
		createConversation(db, { now: 1 });
		expect(documents()).toEqual([]);
		expect(ftsCount()).toBe(0);
	});

	it("follows setting, changing and clearing the title", () => {
		const c = createConversation(db, { now: 1 });
		updateConversation(db, c.id, { title: "first title" });
		expect(match("first")).toEqual([`title:${c.id}`]);

		updateConversation(db, c.id, { title: "second title" });
		expect(match("first")).toEqual([]);
		expect(match("second")).toEqual([`title:${c.id}`]);
		expect(documents()).toHaveLength(1);

		updateConversation(db, c.id, { title: null });
		expect(match("second")).toEqual([]);
		expect(documents()).toEqual([]);
		expect(ftsCount()).toBe(0);
	});

	it("leaves the title row alone on other updates", () => {
		const c = createConversation(db, { title: "stable title", now: 1 });
		const m = add(c.id, [{ type: "text", text: "body" }]);
		updateConversation(db, c.id, { activeLeafId: m.id });
		expect(match("stable")).toEqual([`title:${c.id}`]);
		expect(documents()).toHaveLength(2);
	});
});

describe("conversation deletion", () => {
	it("removes the conversation's rows from search_documents and search_fts", () => {
		const gone = createConversation(db, { title: "shared title", now: 1 });
		const root = add(gone.id, [{ type: "text", text: "shared words" }]);
		addMessage(db, {
			conversationId: gone.id,
			parentId: root.id,
			role: "user",
			content: [{ type: "text", text: "shared child" }],
			now: 20,
		});
		updateConversation(db, gone.id, { activeLeafId: root.id });
		const kept = createConversation(db, { title: "shared kept", now: 2 });
		const keptMessage = add(kept.id, [{ type: "text", text: "shared too" }]);

		db.$client.prepare("DELETE FROM conversations WHERE id = ?").run(gone.id);

		expect(documents()).toEqual([
			{ conversationId: kept.id, messageId: null, body: "shared kept" },
			{
				conversationId: kept.id,
				messageId: keptMessage.id,
				body: "shared too",
			},
		]);
		expect(ftsCount()).toBe(2);
		expect(match("shared")).toEqual([`title:${kept.id}`, keptMessage.id]);
	});
});
