import { writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { createConversation } from "@caw/core";
import { settle } from "@caw/core/testing";
import {
	type AppEvent,
	ConversationSchema,
	GenerationSchema,
	PostMessagesResultSchema,
	PresetViewSchema,
} from "@caw/shared";
import { serve } from "@hono/node-server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as z from "zod";
import {
	createTestContext,
	expectError,
	expectJson,
	type FollowedEvents,
	followEvents,
	type TestContext,
} from "../test-helpers.ts";

let t: TestContext;
let events: FollowedEvents;
let conversationId: string;

beforeEach(async () => {
	t = createTestContext({ answerTitles: false });
	conversationId = createConversation(t.db, { title: "Chat" }).id;
	events = await followEvents(t);
});

afterEach(async () => {
	await t.close();
});

const config: AppEvent = { type: "config" };

function conversation(id = conversationId, detail = true): AppEvent {
	return { type: "conversation", id, detail };
}

function generation(id: string, inConversation = conversationId): AppEvent {
	return { type: "generation", id, conversationId: inConversation };
}

async function send(id = conversationId) {
	const result = await expectJson(
		t.json("POST", `/api/conversations/${id}/messages`, {
			parentId: null,
			message: { role: "user", content: [{ type: "text", text: "Hi" }] },
			generate: {},
		}),
		201,
		PostMessagesResultSchema,
	);
	if (result.generation === null) throw new Error("no generation");
	return { generationId: result.generation.id, stream: await t.llm.next() };
}

describe("GET /api/events", () => {
	it("opens an event stream", async () => {
		expect(events.response.headers.get("content-type")).toMatch(
			/^text\/event-stream/,
		);
		expect(await events.received()).toEqual([]);
	});

	it("reports created, updated, deleted and restored conversations", async () => {
		const { id } = await expectJson(
			t.json("POST", "/api/conversations", {}),
			201,
			ConversationSchema,
		);
		expect(await events.received()).toEqual([conversation(id)]);
		const path = `/api/conversations/${id}`;
		await t.json("PATCH", path, { title: "New" });
		expect(await events.received()).toEqual([conversation(id)]);
		await t.request(path, { method: "DELETE" });
		expect(await events.received()).toEqual([conversation(id)]);
		await t.request(`${path}/restore`, { method: "POST" });
		expect(await events.received()).toEqual([conversation(id)]);
	});

	it("reports a seen conversation without detail", async () => {
		await t.request(`/api/conversations/${conversationId}/seen`, {
			method: "POST",
		});
		expect(await events.received()).toEqual([
			conversation(conversationId, false),
		]);
	});

	it("reports nothing for failed and reading requests", async () => {
		await expectError(
			t.json("PATCH", "/api/conversations/missing", { title: "x" }),
			404,
			"not_found",
		);
		await expectError(
			t.request("/api/conversations/missing/seen", { method: "POST" }),
			404,
			"not_found",
		);
		await t.request("/api/conversations");
		await t.request(`/api/conversations/${conversationId}`);
		await t.request("/api/config/status");
		expect(await events.received()).toEqual([]);
	});

	it("reports an added message", async () => {
		await t.json("POST", `/api/conversations/${conversationId}/messages`, {
			parentId: null,
			message: { role: "user", content: [{ type: "text", text: "Note" }] },
		});
		expect(await events.received()).toEqual([conversation()]);
	});

	it("reports the start and the end of a reply", async () => {
		const { generationId, stream } = await send();
		const changes = [generation(generationId), conversation()];
		expect(await events.received()).toEqual(changes);
		stream.text("Hello");
		stream.finish();
		await t.runner.idle();
		expect(await events.received()).toEqual(changes);
	});

	it("reports the end of an aborted reply", async () => {
		const { generationId } = await send();
		await events.received();
		await t.request(`/api/generations/${generationId}/abort`, {
			method: "POST",
		});
		expect(await events.received()).toEqual([
			generation(generationId),
			conversation(),
		]);
	});

	it("reports a generated title", async () => {
		const { stream } = await send();
		stream.text("Hello");
		stream.finish();
		await t.runner.idle();
		await events.received();
		const title = await expectJson(
			t.request(`/api/conversations/${conversationId}/title-generations`, {
				method: "POST",
			}),
			202,
			GenerationSchema,
		);
		expect(await events.received()).toEqual([generation(title.id)]);
		const titleStream = await t.llm.next();
		titleStream.text("Greeting");
		titleStream.finish();
		await t.runner.idle();
		expect(await events.received()).toEqual([
			generation(title.id),
			conversation(),
		]);
	});

	it("reports changes of the config and the secrets", async () => {
		await t.json("PUT", "/api/providers/p", { type: "openai" });
		expect(await events.received()).toEqual([config]);
		const preset = await expectJson(
			t.json("POST", "/api/presets", {
				name: "P",
				settings: { provider: "p", model: "m" },
			}),
			201,
			PresetViewSchema,
		);
		expect(await events.received()).toEqual([config]);
		await t.json("PATCH", `/api/presets/${preset.id}`, { name: "Q" });
		expect(await events.received()).toEqual([config]);
		await t.request(`/api/presets/${preset.id}`, { method: "DELETE" });
		expect(await events.received()).toEqual([config]);
		await t.json("PATCH", "/api/config/app", { defaultPresetId: null });
		expect(await events.received()).toEqual([config]);
		await t.request("/api/providers/p", { method: "DELETE" });
		expect(await events.received()).toEqual([config]);
		await t.json("PUT", "/api/secrets/s", { value: "sk-test" });
		expect(await events.received()).toEqual([config]);
		await t.request("/api/secrets/s", { method: "DELETE" });
		expect(await events.received()).toEqual([config]);
	});

	it("reports edits of config.json and its load errors", async () => {
		const path = join(t.dataDir, "config.json");
		for (const text of [
			JSON.stringify({ providers: {}, presets: [] }),
			"{ broken",
			JSON.stringify(t.config),
		]) {
			writeFileSync(path, text);
			t.store.reload();
			expect(await events.received()).toEqual([config]);
		}
	});

	it("sends every event to each client", async () => {
		const other = await followEvents(t);
		t.events.publish(config);
		expect(await events.received()).toEqual([config]);
		expect(await other.received()).toEqual([config]);
	});

	it("unsubscribes when the client disconnects", async () => {
		const other = await followEvents(t);
		expect(t.events.subscriberCount).toBe(2);
		await events.close();
		expect(t.events.subscriberCount).toBe(1);
		t.events.publish(config);
		expect(await other.received()).toEqual([config]);
		await other.close();
		expect(t.events.subscriberCount).toBe(0);
	});

	it("does not subscribe for HEAD requests", async () => {
		const res = await t.request("/api/events", { method: "HEAD" });
		expect(res.status).toBe(200);
		await settle();
		expect(t.events.subscriberCount).toBe(1);
	});

	it("unsubscribes when the connection is closed", async () => {
		let port = 0;
		await t.close();
		t = createTestContext({ app: { port: () => port } });
		const server = await new Promise<ReturnType<typeof serve>>((resolve) => {
			const s = serve(
				{ fetch: t.app.fetch, port: 0, hostname: "127.0.0.1" },
				() => resolve(s),
			);
		});
		try {
			port = z
				.custom<AddressInfo>((a) => typeof a === "object" && a !== null)
				.parse(server.address()).port;
			const controller = new AbortController();
			const res = await fetch(`http://127.0.0.1:${port}/api/events`, {
				signal: controller.signal,
			});
			expect(res.status).toBe(200);
			expect(t.events.subscriberCount).toBe(1);
			controller.abort();
			await vi.waitFor(() => expect(t.events.subscriberCount).toBe(0));
		} finally {
			await new Promise((resolve) => server.close(resolve));
		}
	});
});
