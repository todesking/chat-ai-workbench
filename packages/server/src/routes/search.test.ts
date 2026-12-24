import {
	createConversation,
	type Message,
	softDeleteConversation,
	updateConversation,
} from "@caw/core";
import { addMessage } from "@caw/core/testing";
import { SearchPageSchema } from "@caw/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	createTestContext,
	expectError,
	expectJson,
	type TestContext,
} from "../test-helpers.ts";

let t: TestContext;

beforeEach(() => {
	t = createTestContext();
});

afterEach(async () => {
	await t.close();
});

function message(
	conversationId: string,
	text: string,
	options: {
		parent?: Message | null;
		role?: "user" | "assistant";
		now?: number;
		aside?: string;
	} = {},
): Message {
	return addMessage(t.db, {
		conversationId,
		parentId: options.parent?.id ?? null,
		role: options.role ?? "user",
		content: [{ type: "text", text }],
		now: options.now ?? 10,
		aside: options.aside === undefined ? null : { quote: options.aside },
	});
}

const search = (query: string) =>
	t.request(`/api/search?${new URLSearchParams(query)}`);

describe("GET /api/search", () => {
	it("returns the matching conversations with title segments and hits", async () => {
		const c = createConversation(t.db, { title: "About cats", now: 5 }).id;
		const root = message(c, "I like cats", { now: 6 });
		const reply = message(c, "Dogs are fine", {
			parent: root,
			role: "assistant",
			now: 7,
		});
		const aside = message(c, "tell me about cats", {
			parent: reply,
			aside: "Dogs",
			now: 8,
		});
		updateConversation(t.db, c, { activeLeafId: reply.id });
		const other = createConversation(t.db, { title: "Dogs", now: 4 }).id;
		message(other, "nothing", { now: 4 });

		const page = await expectJson(search("q=cats"), 200, SearchPageSchema);
		expect(page.nextCursor).toBeNull();
		expect(page.items).toHaveLength(1);
		const [item] = page.items;
		expect(item?.conversation).toMatchObject({
			id: c,
			title: "About cats",
			running: false,
			unseenResult: null,
		});
		expect(item?.title).toEqual([
			{ text: "About ", match: false },
			{ text: "cats", match: true },
		]);
		expect(item?.hitCount).toBe(2);
		expect(item?.hits).toEqual([
			{
				messageId: root.id,
				role: "user",
				createdAt: 6,
				segments: [
					{ text: "I like ", match: false },
					{ text: "cats", match: true },
				],
				branch: "active",
				asideSource: null,
			},
			{
				messageId: aside.id,
				role: "user",
				createdAt: 8,
				segments: [
					{ text: "tell me about ", match: false },
					{ text: "cats", match: true },
				],
				branch: "aside",
				asideSource: { id: reply.id, onActiveBranch: true },
			},
		]);
	});

	it("pages with the cursor and skips the trash", async () => {
		const [c1, c2, c3, c4] = [1, 2, 3, 4].map((now) => {
			const id = createConversation(t.db, { title: `c${now}`, now }).id;
			message(id, "needle", { now });
			return id;
		});
		softDeleteConversation(t.db, c2 as string);

		const first = await expectJson(
			search("q=needle&limit=2"),
			200,
			SearchPageSchema,
		);
		expect(first.items.map((i) => i.conversation.id)).toEqual([c4, c3]);
		expect(first.nextCursor).not.toBeNull();
		const second = await expectJson(
			search(`q=needle&limit=2&cursor=${first.nextCursor}`),
			200,
			SearchPageSchema,
		);
		expect(second.items.map((i) => i.conversation.id)).toEqual([c1]);
		expect(second.nextCursor).toBeNull();
	});

	it("accepts a cursor only with the terms it was returned for", async () => {
		for (const now of [1, 2]) {
			message(createConversation(t.db, { now }).id, "needle hay", { now });
		}
		const { nextCursor } = await expectJson(
			search("q=needle+hay&limit=1"),
			200,
			SearchPageSchema,
		);
		for (const q of ["needle+hay", "needle++hay+"]) {
			const rest = await expectJson(
				search(`q=${q}&limit=2&cursor=${nextCursor}`),
				200,
				SearchPageSchema,
			);
			expect(rest.items).toHaveLength(1);
		}
		for (const q of ["needle", "%22needle+hay%22"]) {
			await expectError(
				search(`q=${q}&cursor=${nextCursor}`),
				400,
				"invalid_cursor",
			);
		}
		await expectError(
			t.request(`/api/conversations?cursor=${nextCursor}`),
			400,
			"invalid_cursor",
		);
	});

	it("rejects bad queries, cursors and limits", async () => {
		await expectError(search("q="), 400, "validation_error");
		await expectError(t.request("/api/search"), 400, "validation_error");
		await expectError(search("q=%20%20"), 400, "invalid_query");
		await expectError(search("q=%22%22"), 400, "invalid_query");
		await expectError(search("q=a".padEnd(600, "a")), 400, "invalid_query");
		await expectError(
			search(`q=${Array.from({ length: 17 }, (_, i) => `t${i}`).join("+")}`),
			400,
			"invalid_query",
		);
		await expectError(search("q=x&cursor=garbage"), 400, "invalid_cursor");
		await expectError(search("q=x&limit=51"), 400, "validation_error");
	});
});
