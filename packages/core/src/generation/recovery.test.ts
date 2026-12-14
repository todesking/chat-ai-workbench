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
import { recoverInterruptedGenerations } from "./recovery.ts";
import { withStatus } from "./test-helpers.ts";

let db: Db;

beforeEach(() => {
	db = openMemoryDatabase();
});

afterEach(() => {
	db.$client.close();
});

describe("recoverInterruptedGenerations", () => {
	it("marks running generations, and so their messages, as errors, keeping content", () => {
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
			generationId: running.id,
			now: 5,
		});
		updateStreamingMessage(db, streaming.id, {
			content: [{ type: "text", text: "partial" }],
		});

		expect(recoverInterruptedGenerations(db, 100)).toEqual({
			generations: 1,
		});

		const message = withStatus(db, getMessage(db, streaming.id));
		expect(message?.status).toBe("error");
		expect(message?.content).toEqual([{ type: "text", text: "partial" }]);
		const recovered = getGeneration(db, running.id);
		expect(recovered?.status).toBe("error");
		expect(recovered?.finishedAt).toBe(100);
		// The partial content stays on the message only.
		expect(recovered?.output).toBeNull();
		expect(recovered?.error?.code).toBe("interrupted");
		expect(getGeneration(db, finished.id)?.status).toBe("complete");
		expect(withStatus(db, getMessage(db, user.id))?.status).toBe("complete");
		expect(recoverInterruptedGenerations(db, 200)).toEqual({
			generations: 0,
		});
	});
});
