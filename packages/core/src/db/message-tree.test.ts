import type { MessageAside, MessageRole } from "@caw/shared";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createConversation } from "./conversations.ts";
import { type Db, openMemoryDatabase } from "./database.ts";
import {
	getMessagePath,
	hasAsideAncestor,
	pathInTree,
} from "./message-tree.ts";
import { addMessage } from "./messages.ts";
import { messages } from "./schema.ts";

let db: Db;
let conversationId: string;

beforeEach(() => {
	db = openMemoryDatabase();
	conversationId = createConversation(db, { now: 1 }).id;
});

afterEach(() => {
	db.$client.close();
});

function add(parentId: string | null, now: number, role: MessageRole = "user") {
	return addMessage(db, {
		conversationId,
		parentId,
		role,
		content: [{ type: "text", text: `at ${now}` }],
		now,
	});
}

describe("getMessagePath", () => {
	// root(10)
	// ├── a(20) ── a1(30)
	// │         └─ a2(60) ── a2x(70)
	// └── b(40) ── b1(50)
	function buildTree() {
		const root = add(null, 10);
		const a = add(root.id, 20, "assistant");
		const a1 = add(a.id, 30);
		const b = add(root.id, 40, "assistant");
		const b1 = add(b.id, 50);
		const a2 = add(a.id, 60);
		const a2x = add(a2.id, 70, "assistant");
		return { root, a, a1, b, b1, a2, a2x };
	}

	it("returns the path from the root to a leaf", () => {
		const t = buildTree();
		expect(getMessagePath(db, t.a2x.id).map((m) => m.id)).toEqual([
			t.root.id,
			t.a.id,
			t.a2.id,
			t.a2x.id,
		]);
		expect(getMessagePath(db, t.root.id).map((m) => m.id)).toEqual([t.root.id]);
		expect(getMessagePath(db, "missing")).toEqual([]);
	});

	it("returns the messages without their content", () => {
		const root = add(null, 10);
		const reply = add(root.id, 20, "assistant");
		const aside = addMessage(db, {
			conversationId,
			parentId: reply.id,
			role: "user",
			content: [{ type: "text", text: "secret" }],
			aside: { quote: "part" },
			now: 30,
		});
		const node = (
			id: string,
			parentId: string | null,
			role: MessageRole,
			aside: MessageAside | null = null,
		) => ({ id, conversationId, parentId, role, generationId: null, aside });
		// toStrictEqual fails on an additional key such as `content`.
		expect(getMessagePath(db, aside.id)).toStrictEqual([
			node(root.id, null, "user"),
			node(reply.id, root.id, "assistant"),
			node(aside.id, reply.id, "user", { quote: "part" }),
		]);
	});

	it("returns a long path in order", () => {
		const length = 1500;
		// The IDs sort in the opposite order of the path.
		const ids = Array.from(
			{ length },
			(_, i) => `m${String(length - i).padStart(5, "0")}`,
		);
		db.transaction((tx) => {
			for (const [i, id] of ids.entries()) {
				tx.insert(messages)
					.values({
						id,
						conversationId,
						parentId: ids[i - 1] ?? null,
						role: i % 2 === 0 ? "user" : "assistant",
						content: [],
						createdAt: 10,
						aside: i === 0 ? { quote: "q" } : null,
					})
					.run();
			}
		});
		const leafId = ids.at(-1) ?? "";
		expect(getMessagePath(db, leafId).map((m) => m.id)).toEqual(ids);
		expect(hasAsideAncestor(db, leafId)).toBe(true);
	});
});

describe("hasAsideAncestor", () => {
	it("tells whether a message is in an aside", () => {
		const root = add(null, 10);
		const reply = add(root.id, 20, "assistant");
		const main = add(reply.id, 30);
		const asideRoot = addMessage(db, {
			conversationId,
			parentId: reply.id,
			role: "user",
			content: [],
			aside: { quote: "q" },
			now: 40,
		});
		const asideReply = add(asideRoot.id, 50, "assistant");
		const grandchild = add(asideReply.id, 60);
		expect(hasAsideAncestor(db, asideRoot.id)).toBe(true);
		expect(hasAsideAncestor(db, asideReply.id)).toBe(true);
		expect(hasAsideAncestor(db, grandchild.id)).toBe(true);
		expect(hasAsideAncestor(db, root.id)).toBe(false);
		expect(hasAsideAncestor(db, reply.id)).toBe(false);
		expect(hasAsideAncestor(db, main.id)).toBe(false);
		expect(hasAsideAncestor(db, "missing")).toBe(false);

		db.update(messages)
			.set({ parentId: main.id })
			.where(eq(messages.id, root.id))
			.run();
		expect(hasAsideAncestor(db, main.id)).toBe(false);
	});
});

describe("pathInTree", () => {
	it("ends at a missing parent and at a cycle", () => {
		const orphan = { parentId: "gone" };
		const child = { parentId: "orphan" };
		const x = { parentId: "y" };
		const y = { parentId: "x" };
		const tree = new Map(Object.entries({ orphan, child, x, y }));
		expect(pathInTree(tree, "child")).toEqual([orphan, child]);
		expect(pathInTree(tree, "x")).toEqual([y, x]);
		expect(pathInTree(tree, "gone")).toEqual([]);
	});
});
