import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createConversation } from "../db/conversations.ts";
import { type Db, openMemoryDatabase } from "../db/database.ts";
import {
	createGeneration,
	getGeneration,
	updateGeneration,
} from "../db/generations.ts";
import {
	addMessage,
	getMessage,
	updateStreamingMessage,
} from "../db/messages.ts";
import { parseGenerationError, serializeGenerationError } from "./errors.ts";
import { recoverInterruptedGenerations } from "./recovery.ts";

let db: Db;

beforeEach(() => {
	db = openMemoryDatabase();
});

afterEach(() => {
	db.$client.close();
});

describe("recoverInterruptedGenerations", () => {
	it("marks streaming messages and running generations as errors, keeping content", () => {
		const conversationId = createConversation(db, { now: 1 }).id;
		const user = addMessage(db, {
			conversationId,
			parentId: null,
			role: "user",
			content: [{ type: "text", text: "hi" }],
			now: 2,
		});
		const generation = () =>
			createGeneration(db, {
				conversationId,
				purpose: "reply",
				settings: { provider: "p", model: "m" },
				providerSnapshot: { type: "openai" },
				inputMessageIds: [user.id],
				now: 3,
			});
		const running = generation();
		const finished = generation();
		updateGeneration(db, finished.id, { status: "complete", finishedAt: 4 });
		const streaming = addMessage(db, {
			conversationId,
			parentId: user.id,
			role: "assistant",
			content: [],
			status: "streaming",
			generationId: running.id,
			now: 5,
		});
		updateStreamingMessage(db, streaming.id, {
			content: [{ type: "text", text: "partial" }],
		});

		expect(recoverInterruptedGenerations(db, 100)).toEqual({
			messages: 1,
			generations: 1,
		});

		const message = getMessage(db, streaming.id);
		expect(message?.status).toBe("error");
		expect(message?.content).toEqual([{ type: "text", text: "partial" }]);
		const recovered = getGeneration(db, running.id);
		expect(recovered?.status).toBe("error");
		expect(recovered?.finishedAt).toBe(100);
		// The partial content stays on the message only.
		expect(recovered?.output).toBeNull();
		expect(parseGenerationError(recovered?.error ?? null)?.code).toBe(
			"interrupted",
		);
		expect(getGeneration(db, finished.id)?.status).toBe("complete");
		expect(getMessage(db, user.id)?.status).toBe("complete");
		expect(recoverInterruptedGenerations(db, 200)).toEqual({
			messages: 0,
			generations: 0,
		});
	});
});

describe("parseGenerationError", () => {
	it("round-trips serialized errors and wraps plain text", () => {
		const error = {
			code: "rate_limited",
			message: "slow down",
			status: 429,
			details: { error: { type: "rate_limit" } },
		};
		expect(parseGenerationError(serializeGenerationError(error))).toEqual(
			error,
		);
		expect(parseGenerationError("boom")).toEqual({
			code: "unknown",
			message: "boom",
		});
		expect(parseGenerationError(null)).toBeNull();
	});
});
