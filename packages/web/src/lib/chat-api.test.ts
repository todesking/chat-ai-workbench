import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import type { ConversationDetail, Message } from "./api-types.ts";
import {
	addPostedMessages,
	asideComposerText,
	asideRootBody,
	editMessageBody,
	regenerateBody,
	userMessageBody,
} from "./chat-api.ts";
import { queryKeys } from "./queries.ts";

describe("userMessageBody", () => {
	it("sends a user message and asks for a reply", () => {
		expect(userMessageBody("a1", { text: "Hi" })).toEqual({
			parentId: "a1",
			message: { role: "user", content: [{ type: "text", text: "Hi" }] },
			generate: {},
		});
	});

	it("puts the attached files before the text", () => {
		const file = {
			type: "file" as const,
			blobHash: "a".repeat(64),
			mediaType: "image/png",
			filename: "a.png",
		};
		expect(userMessageBody("a1", { text: "Hi", files: [file] })).toEqual({
			parentId: "a1",
			message: {
				role: "user",
				content: [file, { type: "text", text: "Hi" }],
			},
			generate: {},
		});
		expect(
			userMessageBody("a1", { text: "", files: [file] }).message?.content,
		).toEqual([file]);
	});
});

describe("editMessageBody", () => {
	it("adds the new text under the original message's parent", () => {
		expect(editMessageBody({ parentId: "a1" }, { text: "Edited" })).toEqual({
			parentId: "a1",
			message: { role: "user", content: [{ type: "text", text: "Edited" }] },
			generate: {},
		});
	});

	it("keeps a root message at the root", () => {
		expect(editMessageBody({ parentId: null }, { text: "New root" })).toEqual({
			parentId: null,
			message: {
				role: "user",
				content: [{ type: "text", text: "New root" }],
			},
			generate: {},
		});
	});
});

describe("asideRootBody", () => {
	it("marks a user message under the source reply with the quote", () => {
		expect(asideRootBody("a1", "the quote", { text: "Why?" })).toEqual({
			parentId: "a1",
			message: {
				role: "user",
				content: [{ type: "text", text: "Why?" }],
				aside: { quote: "the quote" },
			},
			generate: {},
		});
	});

	it("puts the attached files before the text", () => {
		const file = {
			type: "file" as const,
			blobHash: "a".repeat(64),
			mediaType: "text/plain",
		};
		expect(
			asideRootBody("a1", "q", { text: "Why?", files: [file] }).message
				?.content,
		).toEqual([file, { type: "text", text: "Why?" }]);
	});

	it("passes generation options through", () => {
		expect(
			asideRootBody("a1", "q", { text: "Why?" }, { patch: { model: "m" } })
				.generate,
		).toEqual({ patch: { model: "m" } });
	});
});

describe("editMessageBody in an aside", () => {
	it("keeps the aside mark of an aside root", () => {
		expect(
			editMessageBody(
				{ parentId: "a1", aside: { quote: "q" } },
				{ text: "Again" },
			),
		).toEqual({
			parentId: "a1",
			message: {
				role: "user",
				content: [{ type: "text", text: "Again" }],
				aside: { quote: "q" },
			},
			generate: {},
		});
	});

	it("sends no mark for other messages", () => {
		expect(
			editMessageBody({ parentId: "a1", aside: null }, { text: "Again" })
				.message,
		).toEqual({ role: "user", content: [{ type: "text", text: "Again" }] });
	});
});

describe("asideComposerText", () => {
	it("quotes a line and adds the question", () => {
		expect(asideComposerText("a")).toBe("> a\n\nここについて詳しく説明して");
	});

	it("quotes every line", () => {
		expect(asideComposerText("a\nb")).toBe(
			"> a\n> b\n\nここについて詳しく説明して",
		);
		expect(asideComposerText("a\n\nb")).toBe(
			"> a\n> \n> b\n\nここについて詳しく説明して",
		);
	});

	it("drops line breaks around the quote", () => {
		expect(asideComposerText("a\nb\n")).toBe(
			"> a\n> b\n\nここについて詳しく説明して",
		);
		expect(asideComposerText("\r\na\r\nb\r\n\r\n")).toBe(
			"> a\n> b\n\nここについて詳しく説明して",
		);
	});
});

describe("regenerateBody", () => {
	it("generates after the assistant message's parent without a message", () => {
		const body = regenerateBody({ parentId: "u1", generationId: "g1" });
		expect(body).toEqual({
			parentId: "u1",
			generate: { base: { type: "generation", generationId: "g1" } },
		});
		expect(body).not.toHaveProperty("message");
	});

	it("sends changes relative to the reply's generation", () => {
		expect(
			regenerateBody({ parentId: "u1", generationId: "g1" }, { model: "m" }),
		).toEqual({
			parentId: "u1",
			generate: {
				base: { type: "generation", generationId: "g1" },
				patch: { model: "m" },
			},
		});
	});

	it("takes the settings of the position for a reply without a generation", () => {
		expect(regenerateBody({ parentId: "u1", generationId: null })).toEqual({
			parentId: "u1",
			generate: {},
		});
	});
});

describe("addPostedMessages", () => {
	function message(
		id: string,
		parentId: string | null,
		role: "user" | "assistant",
		aside: Message["aside"] = null,
	): Message {
		return {
			id,
			conversationId: "c1",
			parentId,
			role,
			content: [],
			createdAt: 1,
			aside,
			importedModel: null,
			generation: null,
		};
	}

	function cached(messages: Message[]) {
		const queryClient = new QueryClient();
		queryClient.setQueryData<ConversationDetail>(queryKeys.conversation("c1"), {
			id: "c1",
			title: null,
			createdAt: 1,
			updatedAt: 1,
			deletedAt: null,
			projectId: null,
			source: null,
			running: false,
			unseenResult: null,
			activeLeafId: "a1",
			defaultSettings: null,
			messages,
		});
		return queryClient;
	}

	const base = [message("u1", null, "user"), message("a1", "u1", "assistant")];

	it("moves the active leaf to the new reply on the main thread", () => {
		const queryClient = cached(base);
		addPostedMessages(queryClient, "c1", {
			messages: [message("u2", "a1", "user"), message("a2", "u2", "assistant")],
			generation: { messageId: "a2" },
		});
		const detail = queryClient.getQueryData<ConversationDetail>(
			queryKeys.conversation("c1"),
		);
		expect(detail?.activeLeafId).toBe("a2");
		expect(detail?.messages.map((m) => m.id)).toEqual(["u1", "a1", "u2", "a2"]);
	});

	it("keeps the active leaf when the new reply is in an aside", () => {
		const queryClient = cached([
			...base,
			message("x1", "a1", "user", { quote: "q" }),
			message("xa1", "x1", "assistant"),
		]);
		addPostedMessages(queryClient, "c1", {
			messages: [
				message("xu2", "xa1", "user"),
				message("xa2", "xu2", "assistant"),
			],
			generation: { messageId: "xa2" },
		});
		addPostedMessages(queryClient, "c1", {
			messages: [
				message("y1", "a1", "user", { quote: "r" }),
				message("ya1", "y1", "assistant"),
			],
			generation: { messageId: "ya1" },
		});
		const detail = queryClient.getQueryData<ConversationDetail>(
			queryKeys.conversation("c1"),
		);
		expect(detail?.activeLeafId).toBe("a1");
		expect(detail?.messages).toHaveLength(8);
	});

	it("keeps the active leaf when asked to", () => {
		const queryClient = cached(base);
		addPostedMessages(
			queryClient,
			"c1",
			{
				messages: [
					message("u2", "a1", "user"),
					message("a2", "u2", "assistant"),
				],
				generation: { messageId: "a2" },
			},
			{ keepActiveLeaf: true },
		);
		const detail = queryClient.getQueryData<ConversationDetail>(
			queryKeys.conversation("c1"),
		);
		expect(detail?.activeLeafId).toBe("a1");
		expect(detail?.messages).toHaveLength(4);
	});
});
