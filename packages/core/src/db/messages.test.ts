import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { MessageRole } from "../shared/conversation.ts";
import { createConversation } from "./conversations.ts";
import { type Db, openMemoryDatabase } from "./database.ts";
import { createGeneration, updateGeneration } from "./generations.ts";
import {
	addMessage,
	findLatestLeaf,
	findPreviousVersionGenerationId,
	getMessage,
	getMessageByGenerationId,
	getMessageStatus,
	getMessages,
	getPathToRoot,
	hasAsideAncestor,
	listMessages,
	listSiblings,
	updateStreamingMessage,
} from "./messages.ts";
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

function addGeneration(now: number) {
	return createGeneration(db, {
		conversationId,
		purpose: "reply",
		settings: { provider: "p", model: "m" },
		providerSnapshot: { type: "openai" },
		inputMessageIds: [],
		now,
	});
}

describe("getMessages", () => {
	it("gets several messages by id, skipping unknown ones", () => {
		const a = add(null, 10);
		const b = add(a.id, 20, "assistant");
		const found = getMessages(db, [b.id, "missing", a.id, b.id]);
		expect(found.map((m) => m.id).sort()).toEqual([a.id, b.id].sort());
		expect(getMessages(db, [])).toEqual([]);
	});
});

describe("addMessage / getMessage / listMessages", () => {
	it("stores content parts and lists messages in creation order", () => {
		const root = addMessage(db, {
			conversationId,
			parentId: null,
			role: "user",
			content: [
				{ type: "text", text: "hi" },
				{
					type: "file",
					blobHash: "a".repeat(64),
					mediaType: "image/png",
					filename: "x.png",
				},
			],
			now: 10,
		});
		const reply = addMessage(db, {
			conversationId,
			parentId: root.id,
			role: "assistant",
			content: [
				{
					type: "reasoning",
					text: "thinking",
					providerMetadata: { anthropic: { signature: "sig" } },
				},
				{ type: "text", text: "hello" },
			],
			now: 20,
		});
		expect(getMessageStatus(db, root)).toBe("complete");
		expect(getMessage(db, reply.id)).toEqual(reply);
		expect(listMessages(db, conversationId)).toEqual([root, reply]);
		expect(getMessage(db, "missing")).toBeUndefined();
	});

	it("rejects invalid content and foreign references", () => {
		expect(() =>
			addMessage(db, {
				conversationId,
				parentId: null,
				role: "user",
				// @ts-expect-error unknown part type
				content: [{ type: "image", url: "x" }],
			}),
		).toThrow();

		const other = createConversation(db).id;
		const foreign = addMessage(db, {
			conversationId: other,
			parentId: null,
			role: "user",
			content: [],
		});
		expect(() => add(foreign.id, 5)).toThrow(
			expect.objectContaining({ code: "invalid_reference" }),
		);
		expect(() =>
			addMessage(db, {
				conversationId: "missing",
				parentId: null,
				role: "user",
				content: [],
			}),
		).toThrow(expect.objectContaining({ code: "not_found" }));
	});

	it("links an assistant message to its generation", () => {
		const root = add(null, 10);
		const generation = createGeneration(db, {
			conversationId,
			purpose: "reply",
			settings: { provider: "p", model: "m" },
			providerSnapshot: { type: "openai" },
			inputMessageIds: [root.id],
			now: 15,
		});
		const reply = addMessage(db, {
			conversationId,
			parentId: root.id,
			role: "assistant",
			content: [],
			generationId: generation.id,
			now: 20,
		});
		expect(reply.generationId).toBe(generation.id);
	});
});

describe("asides", () => {
	it("stores the aside mark of a message (null when omitted)", () => {
		const root = add(null, 10);
		const reply = add(root.id, 20, "assistant");
		const aside = addMessage(db, {
			conversationId,
			parentId: reply.id,
			role: "user",
			content: [{ type: "text", text: "> part\n\nmore?" }],
			aside: { quote: "part" },
			now: 30,
		});
		expect(aside.aside).toEqual({ quote: "part" });
		expect(getMessage(db, aside.id)?.aside).toEqual({ quote: "part" });
		expect(listMessages(db, conversationId).map((m) => m.aside)).toEqual([
			null,
			null,
			{ quote: "part" },
		]);
		expect(() =>
			addMessage(db, {
				conversationId,
				parentId: reply.id,
				role: "user",
				content: [],
				aside: { quote: "" },
			}),
		).toThrow();
	});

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

describe("getMessageByGenerationId", () => {
	it("is unique: a generation writes at most one message", () => {
		const user = add(null, 10);
		const generation = addGeneration(11);
		const reply = () =>
			addMessage(db, {
				conversationId,
				parentId: user.id,
				role: "assistant",
				content: [],
				generationId: generation.id,
			});
		const first = reply();
		expect(reply).toThrow(/UNIQUE constraint failed: messages.generation_id/);
		expect(listMessages(db, conversationId).map((m) => m.id)).toEqual([
			user.id,
			first.id,
		]);
		// Messages without a generation do not conflict.
		add(user.id, 20, "assistant");
		add(user.id, 30, "assistant");
		expect(listMessages(db, conversationId)).toHaveLength(4);
	});

	it("finds the message written by a generation", () => {
		const user = add(null, 10);
		const generation = createGeneration(db, {
			conversationId,
			purpose: "reply",
			settings: { provider: "p", model: "m" },
			providerSnapshot: { type: "openai" },
			inputMessageIds: [user.id],
			now: 11,
		});
		const reply = addMessage(db, {
			conversationId,
			parentId: user.id,
			role: "assistant",
			content: [],
			generationId: generation.id,
			now: 12,
		});
		expect(getMessageByGenerationId(db, generation.id)?.id).toBe(reply.id);
		expect(getMessageByGenerationId(db, "missing")).toBeUndefined();
	});
});

describe("updateStreamingMessage", () => {
	it("updates content while the generation runs, then refuses changes", () => {
		const root = add(null, 10);
		const generation = addGeneration(11);
		const reply = addMessage(db, {
			conversationId,
			parentId: root.id,
			role: "assistant",
			content: [],
			generationId: generation.id,
			now: 20,
		});
		const partial = updateStreamingMessage(db, reply.id, {
			content: [{ type: "text", text: "par" }],
		});
		expect(partial.content).toEqual([{ type: "text", text: "par" }]);
		expect(getMessageStatus(db, partial)).toBe("running");

		updateStreamingMessage(db, reply.id, {
			content: [{ type: "text", text: "partial" }],
		});
		for (const status of ["complete", "error", "aborted"] as const) {
			updateGeneration(db, generation.id, { status });
			expect(getMessageStatus(db, reply)).toBe(status);
			expect(() =>
				updateStreamingMessage(db, reply.id, {
					content: [{ type: "text", text: "rewritten" }],
				}),
			).toThrow(expect.objectContaining({ code: "immutable" }));
			expect(getMessage(db, reply.id)?.content).toEqual([
				{ type: "text", text: "partial" },
			]);
		}
	});

	it("refuses messages without a generation and unknown ids", () => {
		const root = add(null, 10);
		expect(() => updateStreamingMessage(db, root.id, { content: [] })).toThrow(
			expect.objectContaining({ code: "immutable" }),
		);
		expect(() =>
			updateStreamingMessage(db, "missing", { content: [] }),
		).toThrow(expect.objectContaining({ code: "not_found" }));
	});
});

describe("tree operations", () => {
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
		expect(getPathToRoot(db, t.a2x.id).map((m) => m.id)).toEqual([
			t.root.id,
			t.a.id,
			t.a2.id,
			t.a2x.id,
		]);
		expect(getPathToRoot(db, t.root.id).map((m) => m.id)).toEqual([t.root.id]);
		expect(getPathToRoot(db, "missing")).toEqual([]);
	});

	it("lists siblings oldest first, including roots", () => {
		const t = buildTree();
		expect(listSiblings(db, t.a2.id).map((m) => m.id)).toEqual([
			t.a1.id,
			t.a2.id,
		]);
		expect(listSiblings(db, t.b.id).map((m) => m.id)).toEqual([t.a.id, t.b.id]);
		const otherRoot = add(null, 80);
		expect(listSiblings(db, t.root.id).map((m) => m.id)).toEqual([
			t.root.id,
			otherRoot.id,
		]);
		const otherConversation = createConversation(db).id;
		addMessage(db, {
			conversationId: otherConversation,
			parentId: null,
			role: "user",
			content: [],
		});
		expect(listSiblings(db, t.root.id)).toHaveLength(2);
		expect(listSiblings(db, "missing")).toEqual([]);
	});

	it("finds the generation of the previous version of a message", () => {
		const root = add(null, 10);
		function reply(now: number, withGeneration = true, parentId = root.id) {
			return addMessage(db, {
				conversationId,
				parentId,
				role: "assistant",
				content: [],
				generationId: withGeneration ? addGeneration(now).id : null,
				now,
			});
		}
		const first = reply(20);
		const second = reply(30);
		const manual = reply(40, false);
		const sameTime = reply(40);
		const fourth = reply(50);
		add(root.id, 45);
		const otherBranch = reply(60, true, add(null, 55).id);

		expect(findPreviousVersionGenerationId(db, first)).toBeUndefined();
		expect(findPreviousVersionGenerationId(db, second)).toBe(
			first.generationId,
		);
		expect(findPreviousVersionGenerationId(db, manual)).toBe(
			second.generationId,
		);
		const [earlier, later] =
			manual.id < sameTime.id ? [manual, sameTime] : [sameTime, manual];
		expect(findPreviousVersionGenerationId(db, later)).toBe(
			earlier.generationId ?? second.generationId,
		);
		expect(findPreviousVersionGenerationId(db, fourth)).toBe(
			sameTime.generationId,
		);
		expect(findPreviousVersionGenerationId(db, otherBranch)).toBeUndefined();
	});

	it("finds the newest leaf under a node", () => {
		const t = buildTree();
		expect(findLatestLeaf(db, t.root.id)?.id).toBe(t.a2x.id);
		expect(findLatestLeaf(db, t.a.id)?.id).toBe(t.a2x.id);
		expect(findLatestLeaf(db, t.b.id)?.id).toBe(t.b1.id);
		expect(findLatestLeaf(db, t.a1.id)?.id).toBe(t.a1.id);
		const b2 = add(t.b.id, 90);
		expect(findLatestLeaf(db, t.root.id)?.id).toBe(b2.id);
		expect(findLatestLeaf(db, "missing")).toBeUndefined();
	});
});
