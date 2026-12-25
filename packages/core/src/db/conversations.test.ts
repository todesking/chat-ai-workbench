import type { GenerationPurpose, GenerationStatus } from "@caw/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	createConversation,
	getConversation,
	getConversationWithStatus,
	listConversations,
	markConversationSeen,
	requireConversation,
	restoreConversation,
	softDeleteConversation,
	updateConversation,
	withConversationStatus,
} from "./conversations.ts";
import { type Db, openMemoryDatabase } from "./database.ts";
import { RepositoryError } from "./errors.ts";
import { createGeneration, updateGeneration } from "./generations.ts";
import { addMessage } from "./messages.ts";
import { createProject } from "./projects.ts";

let db: Db;

beforeEach(() => {
	db = openMemoryDatabase();
});

afterEach(() => {
	db.$client.close();
});

const settings = { provider: "openai", model: "gpt-x" };

const missingError = expect.objectContaining({
	name: "RepositoryError",
	code: "not_found",
	message: "conversation missing not found",
});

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

	it("requires a conversation, in the trash or not", () => {
		const { id } = createConversation(db);
		expect(requireConversation(db, id).id).toBe(id);
		softDeleteConversation(db, id);
		expect(requireConversation(db, id).id).toBe(id);
		expect(() => requireConversation(db, "missing")).toThrow(missingError);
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

describe("conversations in projects", () => {
	const invalidReference = expect.objectContaining({
		code: "invalid_reference",
	});

	it("are created in a project and moved in and out of projects", () => {
		const a = createProject(db, { name: "a" });
		const b = createProject(db, { name: "b" });
		const created = createConversation(db, { projectId: a.id, now: 100 });
		expect(created.projectId).toBe(a.id);
		expect(getConversation(db, created.id)?.projectId).toBe(a.id);
		expect(createConversation(db).projectId).toBeNull();

		expect(
			updateConversation(db, created.id, { projectId: b.id }),
		).toMatchObject({ projectId: b.id, updatedAt: 100 });
		expect(
			updateConversation(db, created.id, { title: "kept" })?.projectId,
		).toBe(b.id);
		expect(
			updateConversation(db, created.id, { projectId: null }),
		).toMatchObject({ projectId: null, title: "kept", updatedAt: 100 });
		expect(getConversationWithStatus(db, created.id)?.projectId).toBeNull();
	});

	it("reject unknown projects", () => {
		const project = createProject(db, { name: "p" });
		const conversation = createConversation(db, { projectId: project.id });

		expect(() => createConversation(db, { projectId: "missing" })).toThrow(
			invalidReference,
		);
		expect(() =>
			updateConversation(db, conversation.id, { projectId: "missing" }),
		).toThrow(invalidReference);
		expect(getConversation(db, conversation.id)?.projectId).toBe(project.id);
		expect(listConversations(db, { state: "all" }).items).toHaveLength(1);
	});

	it("are listed by project, with cursors bound to it", () => {
		const a = createProject(db, { name: "a" });
		const b = createProject(db, { name: "b" });
		const inA = [1, 2, 3].map(
			(t) => createConversation(db, { projectId: a.id, now: t * 100 }).id,
		);
		const inB = createConversation(db, { projectId: b.id, now: 150 }).id;
		const outside = createConversation(db, { now: 250 }).id;
		const deleted = createConversation(db, { projectId: a.id, now: 400 }).id;
		softDeleteConversation(db, deleted, 500);

		const page1 = listConversations(db, { projectId: a.id, limit: 2 });
		expect(page1.items.map((c) => c.id)).toEqual([inA[2], inA[1]]);
		const page2 = listConversations(db, {
			projectId: a.id,
			limit: 2,
			cursor: page1.nextCursor,
		});
		expect(page2.items.map((c) => c.id)).toEqual([inA[0]]);
		expect(page2.nextCursor).toBeUndefined();
		expect(
			listConversations(db, { projectId: b.id }).items.map((c) => c.id),
		).toEqual([inB]);
		expect(
			listConversations(db, { projectId: a.id, state: "deleted" }).items.map(
				(c) => c.id,
			),
		).toEqual([deleted]);
		expect(listConversations(db).items.map((c) => c.id)).toEqual([
			inA[2],
			outside,
			inA[1],
			inB,
			inA[0],
		]);

		const invalidCursor = expect.objectContaining({ code: "invalid_cursor" });
		expect(() =>
			listConversations(db, { projectId: b.id, cursor: page1.nextCursor }),
		).toThrow(invalidCursor);
		expect(() => listConversations(db, { cursor: page1.nextCursor })).toThrow(
			invalidCursor,
		);
		const unfiltered = listConversations(db, { limit: 1 }).nextCursor;
		expect(() =>
			listConversations(db, { projectId: a.id, cursor: unfiltered }),
		).toThrow(invalidCursor);
	});
});

describe("soft delete and restore", () => {
	it("hides deleted conversations unless the state is all", () => {
		const kept = createConversation(db, { now: 100 });
		const removed = createConversation(db, { now: 200 });

		const deleted = softDeleteConversation(db, removed.id, 999);
		expect(deleted?.deletedAt).toBe(999);
		expect(softDeleteConversation(db, removed.id, 1234)?.deletedAt).toBe(999);

		expect(listConversations(db).items.map((c) => c.id)).toEqual([kept.id]);
		expect(
			listConversations(db, { state: "all" }).items.map((c) => c.id),
		).toEqual([removed.id, kept.id]);
		expect(getConversation(db, removed.id)?.deletedAt).toBe(999);

		expect(restoreConversation(db, removed.id)?.deletedAt).toBeNull();
		expect(listConversations(db).items.map((c) => c.id)).toEqual([
			removed.id,
			kept.id,
		]);
	});

	it("lists only deleted conversations by deleted_at for the state deleted", () => {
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
				state: "deleted",
			});
			seen.push(...page.items.map((conv) => conv.id));
			cursor = page.nextCursor;
		} while (cursor !== undefined);
		expect(seen).toEqual(expected);
		expect(seen).not.toContain(alive.id);

		const first = listConversations(db, { limit: 2, state: "deleted" });
		expect(first.items.map((conv) => conv.id)).toEqual(expected.slice(0, 2));
		expect(first.nextCursor).toBeDefined();
		const last = listConversations(db, { limit: 4, state: "deleted" });
		expect(last.items.map((conv) => conv.id)).toEqual(expected);
		expect(last.nextCursor).toBeUndefined();
	});

	it("throws not_found for unknown conversations", () => {
		expect(() => softDeleteConversation(db, "missing")).toThrow(missingError);
		expect(() => restoreConversation(db, "missing")).toThrow(missingError);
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
		expect(() => updateConversation(db, "missing", { title: "x" })).toThrow(
			missingError,
		);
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

	it("rejects an active leaf inside an aside and keeps the value", () => {
		const conv = createConversation(db);
		const user = addMessage(db, {
			conversationId: conv.id,
			parentId: null,
			role: "user",
			content: [],
		});
		const reply = addMessage(db, {
			conversationId: conv.id,
			parentId: user.id,
			role: "assistant",
			content: [],
		});
		const root = addMessage(db, {
			conversationId: conv.id,
			parentId: reply.id,
			role: "user",
			content: [],
			aside: { quote: "q" },
		});
		const inner = addMessage(db, {
			conversationId: conv.id,
			parentId: root.id,
			role: "assistant",
			content: [],
		});
		updateConversation(db, conv.id, { activeLeafId: reply.id });
		for (const id of [root.id, inner.id]) {
			expect(() =>
				updateConversation(db, conv.id, { activeLeafId: id }),
			).toThrow(expect.objectContaining({ code: "invalid_aside" }));
		}
		expect(getConversation(db, conv.id)?.activeLeafId).toBe(reply.id);
		expect(
			updateConversation(db, conv.id, { activeLeafId: user.id }),
		).toMatchObject({ activeLeafId: user.id });
		expect(
			updateConversation(db, conv.id, { activeLeafId: null }),
		).toMatchObject({ activeLeafId: null });
	});
});

describe("conversation status", () => {
	function generation(
		conversationId: string,
		purpose: GenerationPurpose,
		status: GenerationStatus,
		finishedAt: number | null,
		startedAt = 10,
	) {
		const created = createGeneration(db, {
			conversationId,
			purpose,
			settings,
			providerSnapshot: { type: "openai" },
			inputMessageIds: [],
			now: startedAt,
		});
		updateGeneration(db, created.id, { status, finishedAt });
		return created;
	}

	function statusOf(id: string) {
		const item = listConversations(db).items.find((c) => c.id === id);
		return item && { running: item.running, unseenResult: item.unseenResult };
	}

	function seenConversation(seenAt: number) {
		const conv = createConversation(db, { now: 1 });
		markConversationSeen(db, conv.id, seenAt);
		return conv.id;
	}

	it("is idle for a conversation without generations", () => {
		const id = seenConversation(100);
		expect(statusOf(id)).toEqual({ running: false, unseenResult: null });
	});

	it("is running while a reply generation runs", () => {
		const id = seenConversation(100);
		generation(id, "reply", "running", null);
		expect(statusOf(id)).toEqual({ running: true, unseenResult: null });
	});

	it("ignores title generations", () => {
		const id = seenConversation(100);
		generation(id, "title", "running", null);
		generation(id, "title", "complete", 200);
		generation(id, "title", "error", 300);
		expect(statusOf(id)).toEqual({ running: false, unseenResult: null });
	});

	it("reports the newest reply that finished after seen_at", () => {
		const complete = seenConversation(100);
		generation(complete, "reply", "error", 150);
		generation(complete, "reply", "complete", 200);
		expect(statusOf(complete)).toEqual({
			running: false,
			unseenResult: "complete",
		});

		const failed = seenConversation(100);
		generation(failed, "reply", "complete", 150);
		generation(failed, "reply", "error", 200);
		expect(statusOf(failed)?.unseenResult).toBe("error");
	});

	it("ignores replies that finished before seen_at", () => {
		const id = seenConversation(100);
		generation(id, "reply", "complete", 50);
		generation(id, "reply", "error", 100);
		expect(statusOf(id)?.unseenResult).toBeNull();
	});

	it("skips aborted replies", () => {
		const onlyAborted = seenConversation(100);
		generation(onlyAborted, "reply", "aborted", 200);
		expect(statusOf(onlyAborted)?.unseenResult).toBeNull();

		const abortedLast = seenConversation(100);
		generation(abortedLast, "reply", "error", 150);
		generation(abortedLast, "reply", "aborted", 200);
		expect(statusOf(abortedLast)?.unseenResult).toBe("error");
	});

	it("reports no unseen result when seen_at was never recorded", () => {
		const conv = createConversation(db, { now: 1 });
		generation(conv.id, "reply", "complete", 200);
		expect(statusOf(conv.id)).toEqual({ running: false, unseenResult: null });
	});

	it("reports both a running reply and an earlier unseen result", () => {
		const id = seenConversation(100);
		generation(id, "reply", "complete", 200);
		generation(id, "reply", "running", null, 300);
		expect(statusOf(id)).toEqual({ running: true, unseenResult: "complete" });
	});

	it("is the same outside the list", () => {
		const id = seenConversation(100);
		generation(id, "reply", "running", null);
		generation(id, "reply", "error", 200);
		const conv = getConversation(db, id);
		if (conv === undefined) throw new Error("missing");
		const expected = { ...conv, running: true, unseenResult: "error" };
		expect(getConversationWithStatus(db, id)).toEqual(expected);
		expect(withConversationStatus(db, conv)).toEqual(expected);
		expect(getConversationWithStatus(db, "missing")).toBeUndefined();
	});

	it("is computed for the trash too", () => {
		const id = seenConversation(100);
		generation(id, "reply", "complete", 200);
		softDeleteConversation(db, id, 300);
		expect(
			listConversations(db, { state: "deleted" }).items[0]?.unseenResult,
		).toBe("complete");
	});
});

describe("markConversationSeen", () => {
	it("sets seen_at without touching updated_at", () => {
		const conv = createConversation(db, { now: 100 });
		expect(markConversationSeen(db, conv.id, 500)).toBe(true);
		expect(getConversation(db, conv.id)).toMatchObject({
			seenAt: 500,
			updatedAt: 100,
		});
	});

	it("refuses missing and deleted conversations", () => {
		const conv = createConversation(db, { now: 100 });
		softDeleteConversation(db, conv.id, 200);
		expect(markConversationSeen(db, conv.id, 500)).toBe(false);
		expect(getConversation(db, conv.id)?.seenAt).toBeNull();
		expect(markConversationSeen(db, "missing", 500)).toBe(false);
	});
});
