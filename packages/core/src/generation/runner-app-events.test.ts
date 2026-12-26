import type { AppEvent, Config, MessageContent } from "@caw/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createConversation, getConversation } from "../db/conversations.ts";
import { type Db, openMemoryDatabase } from "../db/database.ts";
import { getGeneration } from "../db/generations.ts";
import { listMessages } from "../db/messages.ts";
import type { Conversations } from "../operations/conversations.ts";
import { runnerWithOperations } from "../operations/test-helpers.ts";
import type { GenerationRunner } from "./runner.ts";
import { type MockLlm, mockLlm, testProviders } from "./test-helpers.ts";

const config: Config = {
	providers: {
		mock: { type: "openai-compatible", baseURL: "http://llm.test/v1" },
	},
	presets: [{ id: "p", name: "P", settings: { provider: "mock", model: "m" } }],
	defaultPresetId: "p",
};

let db: Db;
let llm: MockLlm;
let runner: GenerationRunner;
let conversations: Conversations;
let events: AppEvent[];
// What a subscriber reads from the database when it receives each event.
let stored: unknown[];

function readBack(event: AppEvent): unknown {
	if (event.type === "generation") {
		return getGeneration(db, event.id)?.status;
	}
	if (event.type === "conversation") {
		return {
			title: getConversation(db, event.id)?.title,
			contents: listMessages(db, event.id).map((m) => m.content),
		};
	}
	return undefined;
}

beforeEach(() => {
	db = openMemoryDatabase();
	llm = mockLlm();
	events = [];
	stored = [];
	({ runner, conversations } = runnerWithOperations({
		db,
		config: { getConfig: () => structuredClone(config) },
		providers: testProviders(() => config),
		streamLlm: llm.streamLlm,
		events: {
			publish(event) {
				expect(db.$client.inTransaction).toBe(false);
				events.push(event);
				stored.push(readBack(event));
			},
		},
		logger: { warn: () => {} },
	}));
});

afterEach(async () => {
	await runner.close();
	db.$client.close();
});

function text(value: string): MessageContent {
	return [{ type: "text", text: value }];
}

function newConversation(title: string | null = "Chat"): string {
	return createConversation(db, { title }).id;
}

function send(conversationId: string): string {
	const { generation } = conversations.postMessages({
		conversationId,
		parentId: null,
		message: { role: "user", content: text("Q") },
		generate: {},
	});
	if (generation === undefined) throw new Error("no generation");
	return generation.id;
}

// The events and what was stored when they were published, since the last
// call.
function published() {
	return { events: events.splice(0), stored: stored.splice(0) };
}

describe("GenerationRunner app events", () => {
	it("reports an added message", () => {
		const id = newConversation();
		conversations.postMessages({
			conversationId: id,
			parentId: null,
			message: { role: "user", content: text("Q") },
		});
		expect(published()).toEqual({
			events: [{ type: "conversation", id, detail: true }],
			stored: [{ title: "Chat", contents: [text("Q")] }],
		});
	});

	it("reports nothing when the request is rejected", () => {
		const id = newConversation();
		expect(() =>
			conversations.postMessages({
				conversationId: id,
				parentId: null,
				generate: {},
			}),
		).toThrow();
		expect(() => runner.regenerateTitle(id)).toThrow();
		expect(events).toEqual([]);
	});

	it("reports the start and the end of a reply once they are stored", async () => {
		const id = newConversation();
		const generationId = send(id);
		const changes: AppEvent[] = [
			{ type: "generation", id: generationId, conversationId: id },
			{ type: "conversation", id, detail: true },
		];
		expect(published()).toEqual({
			events: changes,
			stored: ["running", { title: "Chat", contents: [text("Q"), []] }],
		});

		const stream = await llm.next();
		stream.text("A");
		stream.finish();
		await runner.idle();
		expect(published()).toEqual({
			events: changes,
			stored: ["complete", { title: "Chat", contents: [text("Q"), text("A")] }],
		});
	});

	it("reports the end of aborted and failed replies", async () => {
		const id = newConversation();
		for (const status of ["aborted", "error"]) {
			const generationId = send(id);
			const stream = await llm.next();
			published();
			if (status === "aborted") runner.abort(generationId);
			else
				stream.fail({
					code: "invalid_request",
					message: "boom",
					retryable: false,
				});
			await runner.idle();
			const end = published();
			expect(end.events).toEqual([
				{ type: "generation", id: generationId, conversationId: id },
				{ type: "conversation", id, detail: true },
			]);
			expect(end.stored[0]).toBe(status);
		}
	});

	it("reports the title set by the generation after a reply", async () => {
		const id = newConversation(null);
		send(id);
		const reply = await llm.next();
		reply.text("A");
		reply.finish();
		const stream = await llm.next();
		const titleStart = events.at(-1);
		expect(titleStart).toMatchObject({ type: "generation" });
		published();
		stream.text("Trip");
		stream.finish();
		await runner.idle();
		const end = published();
		expect(end.events).toEqual([
			titleStart,
			{ type: "conversation", id, detail: true },
		]);
		expect(end.stored).toEqual([
			"complete",
			{ title: "Trip", contents: [text("Q"), text("A")] },
		]);
	});

	it("reports only the generation when a title generation fails", async () => {
		const id = newConversation();
		send(id);
		const reply = await llm.next();
		reply.text("A");
		reply.finish();
		await runner.idle();
		published();
		const generation = runner.regenerateTitle(id);
		const change = {
			type: "generation",
			id: generation.id,
			conversationId: id,
		};
		expect(published()).toEqual({ events: [change], stored: ["running"] });
		(await llm.next()).fail({
			code: "invalid_request",
			message: "boom",
			retryable: false,
		});
		await runner.idle();
		expect(published()).toEqual({ events: [change], stored: ["error"] });
	});
});
