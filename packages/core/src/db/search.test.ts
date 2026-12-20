import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { MessageRole } from "../shared/conversation.ts";
import type { SearchSegment } from "../shared/search.ts";
import {
	createConversation,
	softDeleteConversation,
	updateConversation,
} from "./conversations.ts";
import { type Db, openMemoryDatabase } from "./database.ts";
import { addMessage } from "./messages.ts";
import type { Message } from "./schema.ts";
import { parseSearchQuery, searchConversations } from "./search.ts";

let db: Db;

beforeEach(() => {
	db = openMemoryDatabase();
});

afterEach(() => {
	db.$client.close();
});

function conversation(title: string | null = null, now = 1): string {
	return createConversation(db, { title, now }).id;
}

function message(
	conversationId: string,
	text: string,
	options: {
		parent?: Message | null;
		role?: MessageRole;
		now?: number;
		aside?: string;
	} = {},
): Message {
	return addMessage(db, {
		conversationId,
		parentId: options.parent?.id ?? null,
		role: options.role ?? "user",
		content: [{ type: "text", text }],
		now: options.now ?? 10,
		aside: options.aside === undefined ? null : { quote: options.aside },
	});
}

function search(
	query: string,
	options: { cursor?: string; limit?: number } = {},
) {
	return searchConversations(db, { query, ...options });
}

function ids(query: string): string[] {
	return search(query).items.map((item) => item.conversation.id);
}

function invalidQuery(fn: () => unknown) {
	expect(fn).toThrow(
		expect.objectContaining({
			name: "RepositoryError",
			code: "invalid_query",
		}),
	);
}

const marked = (segments: SearchSegment[] | null) =>
	segments?.map((s) => (s.match ? `[${s.text}]` : s.text)).join("") ?? null;

describe("parseSearchQuery", () => {
	it("splits at whitespace, including ideographic spaces", () => {
		expect(parseSearchQuery("foo bar　型\t設定")).toEqual([
			"foo",
			"bar",
			"型",
			"設定",
		]);
	});

	it("keeps quoted phrases and runs an unclosed quote to the end", () => {
		expect(parseSearchQuery('"foo bar" baz "qux quux')).toEqual([
			"foo bar",
			"baz",
			"qux quux",
		]);
	});

	it("accepts up to 16 terms and 500 characters", () => {
		expect(parseSearchQuery(Array(16).fill("a").join(" "))).toHaveLength(16);
		expect(parseSearchQuery("a".repeat(500))).toEqual(["a".repeat(500)]);
	});

	it("rejects queries without terms", () => {
		invalidQuery(() => parseSearchQuery(""));
		invalidQuery(() => parseSearchQuery(" 　\t"));
		invalidQuery(() => parseSearchQuery('""'));
	});

	it("rejects more than 16 terms or more than 500 characters", () => {
		invalidQuery(() => parseSearchQuery(Array(17).fill("a").join(" ")));
		invalidQuery(() => parseSearchQuery("a".repeat(501)));
	});

	it("is checked by searchConversations", () => {
		invalidQuery(() => search("  "));
	});
});

describe("searchConversations", () => {
	describe("matching", () => {
		it("finds conversations where every term occurs somewhere", () => {
			const both = conversation("Rust ownership");
			message(both, "how does the borrow checker work");
			const split = conversation(null);
			message(split, "ownership rules", { now: 11 });
			message(split, "what about the checker", { now: 12 });
			const one = conversation("ownership only");
			message(one, "nothing else");

			expect(ids("ownership checker").sort()).toEqual([both, split].sort());
			expect(ids("ownership")).toHaveLength(3);
			expect(ids("ownership missing")).toEqual([]);
		});

		it("ignores ASCII case in long and short terms", () => {
			const c = conversation(null);
			message(c, "TypeScript Go");
			expect(ids("typescript")).toEqual([c]);
			expect(ids("go")).toEqual([c]);
			expect(ids("GO TYPESCRIPT")).toEqual([c]);
		});

		it("mixes short and long terms, Japanese included", () => {
			const c = conversation("型の設定について");
			message(c, "ファイルを読み込む");
			const other = conversation("型の話");
			message(other, "別の内容");

			expect(ids("型 ファイル")).toEqual([c]);
			expect(ids("設定 読み込む")).toEqual([c]);
			expect(ids("型").sort()).toEqual([c, other].sort());
			expect(ids("型 設定 ファイル 読み込む")).toEqual([c]);
			expect(ids("型 存在しない")).toEqual([]);
		});

		it("matches quoted phrases with spaces and LIKE wildcards literally", () => {
			const c = conversation(null);
			message(c, "use 100% of a_b with foo bar");
			const other = conversation(null);
			message(other, "use 100 of axb with foo  bar");

			expect(ids('"foo bar"')).toEqual([c]);
			expect(ids("0%")).toEqual([c]);
			expect(ids("a_")).toEqual([c]);
		});

		it("leaves out conversations in the trash", () => {
			const kept = conversation("kept topic");
			const trashed = conversation("trashed topic");
			softDeleteConversation(db, trashed);
			expect(ids("topic")).toEqual([kept]);
		});
	});

	describe("order and paging", () => {
		it("orders by updated_at then id, descending, and pages with the cursor", () => {
			const created = [5, 3, 3, 4, 1].map((now) =>
				conversation("same topic", now),
			);
			const tie = created.slice(1, 3).sort().reverse();
			const expected = [created[0], created[3], ...tie, created[4]];

			const first = search("topic", { limit: 2 });
			expect(first.items.map((i) => i.conversation.id)).toEqual(
				expected.slice(0, 2),
			);
			expect(first.nextCursor).toBeDefined();
			const second = search("topic", { limit: 2, cursor: first.nextCursor });
			expect(second.items.map((i) => i.conversation.id)).toEqual(
				expected.slice(2, 4),
			);
			const third = search("topic", { limit: 2, cursor: second.nextCursor });
			expect(third.items.map((i) => i.conversation.id)).toEqual(
				expected.slice(4),
			);
			expect(third.nextCursor).toBeUndefined();
		});

		it("returns 20 conversations by default", () => {
			for (let i = 0; i < 21; i++) conversation("topic", i + 1);
			const page = search("topic");
			expect(page.items).toHaveLength(20);
			expect(page.nextCursor).toBeDefined();
		});

		it("accepts limits from 1 to 50", () => {
			conversation("topic");
			expect(search("topic", { limit: 50 }).items).toHaveLength(1);
			expect(() => search("topic", { limit: 51 })).toThrow(RangeError);
			expect(() => search("topic", { limit: 0 })).toThrow(RangeError);
		});

		it("rejects an invalid cursor", () => {
			expect(() => search("topic", { cursor: "nope" })).toThrow(
				expect.objectContaining({ code: "invalid_cursor" }),
			);
		});
	});

	describe("results", () => {
		it("returns the conversation with its status", () => {
			const c = conversation("topic");
			const [item] = search("topic").items;
			expect(item?.conversation).toMatchObject({
				id: c,
				title: "topic",
				running: false,
				unseenResult: null,
			});
		});

		it("counts the hit messages and shows the oldest three", () => {
			const c = conversation(null);
			const parent = message(c, "unrelated", { now: 1 });
			message(c, "late topic", { parent, now: 50 });
			const m2 = message(c, "topic two", {
				parent,
				now: 20,
				role: "assistant",
			});
			message(c, "topic four", { parent, now: 40 });
			const m1 = message(c, "topic one", { parent, now: 10 });
			const m3 = message(c, "and TOPIC three", { parent, now: 30 });
			message(c, "nothing here", { parent, now: 5 });

			const [item] = search("topic").items;
			expect(item?.hitCount).toBe(5);
			expect(item?.hits.map((h) => h.messageId)).toEqual([m1.id, m2.id, m3.id]);
			expect(item?.hits[1]).toMatchObject({
				role: "assistant",
				createdAt: 20,
			});
			expect(item?.hits.map((h) => marked(h.segments))).toEqual([
				"[topic] one",
				"[topic] two",
				"and [TOPIC] three",
			]);
		});

		it("counts messages matching any term", () => {
			const c = conversation(null);
			message(c, "alpha", { now: 1 });
			message(c, "beta", { now: 2 });
			message(c, "gamma", { now: 3 });
			const [item] = search("alpha beta").items;
			expect(item?.hitCount).toBe(2);
		});

		it("cuts long messages around the first occurrence", () => {
			const c = conversation(null);
			message(c, `${"x".repeat(300)} topic\n${"y".repeat(300)}`);
			const [item] = search("topic").items;
			const segments = item?.hits[0]?.segments ?? [];
			const text = segments.map((s) => s.text).join("");
			expect(text.startsWith("…")).toBe(true);
			expect(text.endsWith("…")).toBe(true);
			expect(text.length).toBeLessThanOrEqual(202);
			expect(segments.filter((s) => s.match)).toEqual([
				{ text: "topic", match: true },
			]);
		});

		it("leaves the citation markers out of the snippets", () => {
			const c = conversation(null);
			message(
				c,
				"Rust is fast.\ue200cite\ue202turn0search0\ue201 Rust is safe.",
				{ role: "assistant" },
			);
			const [item] = search("rust").items;
			expect(marked(item?.hits[0]?.segments ?? null)).toBe(
				"[Rust] is fast. [Rust] is safe.",
			);
		});

		it("splits the title when a term occurs in it, otherwise null", () => {
			const titled = conversation("Rust and Go", 2);
			message(titled, "about go", { now: 20 });
			const bodyOnly = conversation("Something else", 1);
			message(bodyOnly, "rust in body", { now: 10 });

			const items = search("rust").items;
			expect(items.map((i) => i.conversation.id)).toEqual([titled, bodyOnly]);
			expect(marked(items[0]?.title ?? null)).toBe("[Rust] and Go");
			expect(items[0]?.hitCount).toBe(0);
			expect(items[0]?.hits).toEqual([]);
			expect(items[1]?.title).toBeNull();
			expect(items[1]?.hitCount).toBe(1);

			expect(marked(search("go rust").items[0]?.title ?? null)).toBe(
				"[Rust] and [Go]",
			);
		});
	});

	describe("branches", () => {
		// u1 - a1 - u2 - a2 (active leaf)
		//         \- u3 - a3
		//         \- aside x1 - ax1 - aside x2
		//                  a3 - aside y1 - ay1
		function tree() {
			const c = conversation(null);
			const u1 = message(c, "word-u1", { now: 1 });
			const a1 = message(c, "word-a1", {
				parent: u1,
				role: "assistant",
				now: 2,
			});
			const u2 = message(c, "word-u2", { parent: a1, now: 3 });
			const a2 = message(c, "word-a2", {
				parent: u2,
				role: "assistant",
				now: 4,
			});
			const u3 = message(c, "word-u3", { parent: a1, now: 5 });
			const a3 = message(c, "word-a3", {
				parent: u3,
				role: "assistant",
				now: 6,
			});
			const x1 = message(c, "word-x1", { parent: a1, aside: "q", now: 7 });
			const ax1 = message(c, "word-ax1", {
				parent: x1,
				role: "assistant",
				now: 8,
			});
			message(c, "word-x2", { parent: ax1, aside: "q2", now: 9 });
			const y1 = message(c, "word-y1", { parent: a3, aside: "q", now: 10 });
			message(c, "word-ay1", {
				parent: y1,
				role: "assistant",
				now: 11,
			});
			updateConversation(db, c, { activeLeafId: a2.id });
			return { a1, a3 };
		}

		function hit(word: string) {
			const hits = search(word).items[0]?.hits ?? [];
			expect(hits).toHaveLength(1);
			const [h] = hits;
			return { branch: h?.branch, asideSource: h?.asideSource };
		}

		it("marks messages on the active path as active", () => {
			tree();
			for (const word of ["word-u1", "word-a1", "word-u2", "word-a2"]) {
				expect(hit(word)).toEqual({ branch: "active", asideSource: null });
			}
		});

		it("marks messages on other branches as other", () => {
			tree();
			for (const word of ["word-u3", "word-a3"]) {
				expect(hit(word)).toEqual({ branch: "other", asideSource: null });
			}
		});

		it("gives the outermost aside's source on the active path", () => {
			const { a1 } = tree();
			for (const word of ["word-x1", "word-ax1", "word-x2"]) {
				expect(hit(word)).toEqual({
					branch: "aside",
					asideSource: { id: a1.id, onActiveBranch: true },
				});
			}
		});

		it("gives an aside's source off the active path", () => {
			const { a3 } = tree();
			for (const word of ["word-y1", "word-ay1"]) {
				expect(hit(word)).toEqual({
					branch: "aside",
					asideSource: { id: a3.id, onActiveBranch: false },
				});
			}
		});

		it("marks every message as other without an active leaf", () => {
			const c = conversation(null);
			message(c, "lonely topic");
			expect(search("topic").items[0]?.hits[0]).toMatchObject({
				branch: "other",
				asideSource: null,
			});
		});
	});
});
