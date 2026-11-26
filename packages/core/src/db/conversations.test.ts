import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	createConversation,
	getConversation,
	listConversations,
	restoreConversation,
	softDeleteConversation,
	updateConversation,
} from "./conversations.ts";
import { type Db, openMemoryDatabase } from "./database.ts";
import { RepositoryError } from "./errors.ts";
import { addMessage } from "./messages.ts";

let db: Db;

beforeEach(() => {
	db = openMemoryDatabase();
});

afterEach(() => {
	db.$client.close();
});

const settings = { provider: "openai", model: "gpt-x" };

describe("createConversation / getConversation", () => {
	it("stores and reads back a conversation", () => {
		const created = createConversation(db, {
			title: "hello",
			defaultSettings: settings,
			now: 1000,
		});
		expect(created).toMatchObject({
			title: "hello",
			createdAt: 1000,
			updatedAt: 1000,
			deletedAt: null,
			activeLeafId: null,
			defaultSettings: settings,
		});
		expect(created.id).toMatch(/^[0-9a-f-]{36}$/);
		expect(getConversation(db, created.id)).toEqual(created);
		expect(getConversation(db, "missing")).toBeUndefined();
	});

	it("rejects invalid default settings", () => {
		expect(() =>
			createConversation(db, {
				defaultSettings: { provider: "", model: "m" },
			}),
		).toThrow();
	});
});

describe("listConversations", () => {
	it("pages by updated_at descending with a cursor", () => {
		const ids = [1, 2, 3, 4, 5].map(
			(t) => createConversation(db, { now: t * 100 }).id,
		);
		const expected = [...ids].reverse();

		const page1 = listConversations(db, { limit: 2 });
		expect(page1.items.map((c) => c.id)).toEqual(expected.slice(0, 2));
		expect(page1.nextCursor).toBeDefined();

		const page2 = listConversations(db, { limit: 2, cursor: page1.nextCursor });
		expect(page2.items.map((c) => c.id)).toEqual(expected.slice(2, 4));

		const page3 = listConversations(db, { limit: 2, cursor: page2.nextCursor });
		expect(page3.items.map((c) => c.id)).toEqual(expected.slice(4));
		expect(page3.nextCursor).toBeUndefined();
	});

	it("does not skip or repeat rows sharing the same updated_at", () => {
		const ids = Array.from(
			{ length: 5 },
			() => createConversation(db, { now: 500 }).id,
		);
		const seen: string[] = [];
		let cursor: string | undefined;
		do {
			const page = listConversations(db, { limit: 2, cursor });
			seen.push(...page.items.map((c) => c.id));
			cursor = page.nextCursor;
		} while (cursor !== undefined);
		expect(seen).toEqual([...ids].sort().reverse());
	});

	it("orders by latest message activity", () => {
		const a = createConversation(db, { now: 100 });
		const b = createConversation(db, { now: 200 });
		addMessage(db, {
			conversationId: a.id,
			parentId: null,
			role: "user",
			content: [{ type: "text", text: "hi" }],
			now: 300,
		});
		expect(listConversations(db).items.map((c) => c.id)).toEqual([a.id, b.id]);
		expect(getConversation(db, a.id)?.updatedAt).toBe(300);
	});

	it("rejects malformed cursors and limits", () => {
		expect(() => listConversations(db, { cursor: "not-a-cursor" })).toThrow(
			RepositoryError,
		);
		expect(() => listConversations(db, { limit: 0 })).toThrow(RangeError);
	});
});

describe("soft delete and restore", () => {
	it("hides deleted conversations unless includeDeleted is set", () => {
		const kept = createConversation(db, { now: 100 });
		const removed = createConversation(db, { now: 200 });

		const deleted = softDeleteConversation(db, removed.id, 999);
		expect(deleted?.deletedAt).toBe(999);
		expect(softDeleteConversation(db, removed.id, 1234)?.deletedAt).toBe(999);

		expect(listConversations(db).items.map((c) => c.id)).toEqual([kept.id]);
		expect(
			listConversations(db, { includeDeleted: true }).items.map((c) => c.id),
		).toEqual([removed.id, kept.id]);
		expect(getConversation(db, removed.id)?.deletedAt).toBe(999);

		expect(restoreConversation(db, removed.id)?.deletedAt).toBeNull();
		expect(listConversations(db).items.map((c) => c.id)).toEqual([
			removed.id,
			kept.id,
		]);
	});

	it("lists only deleted conversations by deleted_at with deletedOnly", () => {
		const alive = createConversation(db, { now: 900 });
		const a = createConversation(db, { now: 100 });
		const b = createConversation(db, { now: 200 });
		const c = createConversation(db, { now: 300 });
		const d = createConversation(db, { now: 400 });
		softDeleteConversation(db, d.id, 1000);
		softDeleteConversation(db, a.id, 3000);
		softDeleteConversation(db, c.id, 2000);
		softDeleteConversation(db, b.id, 2000);
		const expected = [a.id, ...[b.id, c.id].sort().reverse(), d.id];

		const seen: string[] = [];
		let cursor: string | undefined;
		do {
			const page = listConversations(db, {
				limit: 2,
				cursor,
				deletedOnly: true,
				includeDeleted: false,
			});
			seen.push(...page.items.map((conv) => conv.id));
			cursor = page.nextCursor;
		} while (cursor !== undefined);
		expect(seen).toEqual(expected);
		expect(seen).not.toContain(alive.id);

		const first = listConversations(db, { limit: 2, deletedOnly: true });
		expect(first.items.map((conv) => conv.id)).toEqual(expected.slice(0, 2));
		expect(first.nextCursor).toBeDefined();
		const last = listConversations(db, { limit: 4, deletedOnly: true });
		expect(last.items.map((conv) => conv.id)).toEqual(expected);
		expect(last.nextCursor).toBeUndefined();
	});

	it("returns undefined for unknown conversations", () => {
		expect(softDeleteConversation(db, "missing")).toBeUndefined();
		expect(restoreConversation(db, "missing")).toBeUndefined();
	});
});

describe("updateConversation", () => {
	it("updates title, default settings and active leaf", () => {
		const conv = createConversation(db, { now: 100 });
		const msg = addMessage(db, {
			conversationId: conv.id,
			parentId: null,
			role: "user",
			content: [],
			now: 200,
		});
		const updated = updateConversation(db, conv.id, {
			title: "renamed",
			defaultSettings: settings,
			activeLeafId: msg.id,
		});
		expect(updated).toMatchObject({
			title: "renamed",
			defaultSettings: settings,
			activeLeafId: msg.id,
			updatedAt: 200,
		});
		expect(
			updateConversation(db, conv.id, { title: null, defaultSettings: null }),
		).toMatchObject({
			title: null,
			defaultSettings: null,
			activeLeafId: msg.id,
		});
		expect(updateConversation(db, "missing", { title: "x" })).toBeUndefined();
	});

	it("rejects an active leaf from another conversation", () => {
		const a = createConversation(db);
		const b = createConversation(db);
		const msg = addMessage(db, {
			conversationId: b.id,
			parentId: null,
			role: "user",
			content: [],
		});
		expect(() =>
			updateConversation(db, a.id, { activeLeafId: msg.id }),
		).toThrow(expect.objectContaining({ code: "invalid_reference" }));
	});
});
