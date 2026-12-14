import { describe, expect, it } from "vitest";
import {
	conversationMark,
	hasRunningConversation,
	hasStreamingReply,
	runningGeneration,
} from "./conversation-status.ts";

describe("conversationMark", () => {
	it("prefers a running reply over an unseen result", () => {
		expect(
			conversationMark({ running: true, unseenResult: "error" }, false),
		).toBe("generating");
		expect(conversationMark({ running: true, unseenResult: null }, true)).toBe(
			"generating",
		);
	});

	it("shows unseen results except in the open conversation", () => {
		expect(
			conversationMark({ running: false, unseenResult: "complete" }, false),
		).toBe("complete");
		expect(
			conversationMark({ running: false, unseenResult: "error" }, false),
		).toBe("error");
		expect(
			conversationMark({ running: false, unseenResult: "error" }, true),
		).toBeNull();
		expect(
			conversationMark({ running: false, unseenResult: null }, false),
		).toBeNull();
	});
});

describe("hasRunningConversation", () => {
	it("looks through every loaded page", () => {
		expect(hasRunningConversation(undefined)).toBe(false);
		expect(
			hasRunningConversation([
				{ items: [{ running: false }] },
				{ items: [{ running: false }, { running: true }] },
			]),
		).toBe(true);
		expect(hasRunningConversation([{ items: [{ running: false }] }])).toBe(
			false,
		);
	});
});

describe("runningGeneration", () => {
	it("returns the message's generation only while it runs", () => {
		const running = { id: "g", status: "running" };
		expect(runningGeneration({ generation: running })).toBe(running);
		for (const status of ["complete", "error", "aborted"]) {
			expect(runningGeneration({ generation: { status } })).toBeNull();
		}
		expect(runningGeneration({ generation: null })).toBeNull();
	});
});

describe("hasStreamingReply", () => {
	it("is true while a reply is being generated", () => {
		expect(
			hasStreamingReply([
				{ generation: null },
				{ generation: { status: "running" } },
			]),
		).toBe(true);
		expect(
			hasStreamingReply([
				{ generation: null },
				{ generation: { status: "error" } },
			]),
		).toBe(false);
	});
});
