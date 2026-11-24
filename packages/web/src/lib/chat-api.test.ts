import { describe, expect, it } from "vitest";
import {
	editMessageBody,
	regenerateBody,
	userMessageBody,
} from "./chat-api.ts";

describe("userMessageBody", () => {
	it("sends a user message and asks for a reply", () => {
		expect(userMessageBody("a1", "Hi")).toEqual({
			parentId: "a1",
			message: { role: "user", content: [{ type: "text", text: "Hi" }] },
			generate: {},
		});
	});
});

describe("editMessageBody", () => {
	it("adds the new text under the original message's parent", () => {
		expect(editMessageBody({ parentId: "a1" }, "Edited")).toEqual({
			parentId: "a1",
			message: { role: "user", content: [{ type: "text", text: "Edited" }] },
			generate: {},
		});
	});

	it("keeps a root message at the root", () => {
		expect(editMessageBody({ parentId: null }, "New root")).toEqual({
			parentId: null,
			message: {
				role: "user",
				content: [{ type: "text", text: "New root" }],
			},
			generate: {},
		});
	});
});

describe("regenerateBody", () => {
	it("generates after the assistant message's parent without a message", () => {
		const body = regenerateBody({ parentId: "u1" });
		expect(body).toEqual({ parentId: "u1", generate: {} });
		expect(body).not.toHaveProperty("message");
	});

	it("passes generation options through", () => {
		expect(
			regenerateBody({ parentId: "u1" }, { settings: { model: "m" } }),
		).toEqual({ parentId: "u1", generate: { settings: { model: "m" } } });
	});
});
