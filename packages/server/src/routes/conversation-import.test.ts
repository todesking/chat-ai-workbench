import {
	createConversation,
	createProject,
	getConversation,
	listSiblings,
	putBlob,
	trashProject,
} from "@caw/core/testing";
import {
	ConversationDetailSchema,
	ConversationPageSchema,
	ImportConversationResultSchema,
	PostMessagesResultSchema,
	SearchPageSchema,
} from "@caw/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	createTestContext,
	expectError,
	expectJson,
	followEvents,
	type TestContext,
} from "../test-helpers.ts";
import { IMPORT_MAX_BYTES } from "./conversations.ts";

let t: TestContext;

beforeEach(() => {
	t = createTestContext();
});

afterEach(async () => {
	await t.close();
});

function text(value: string) {
	return [{ type: "text" as const, text: value }];
}

type ImportMessage = {
	key: string;
	parentKey: string | null;
	role: "user" | "assistant";
	content: unknown[];
	createdAt: number;
	aside?: { quote: string } | null;
	model?: string | null;
};

function message(
	key: string,
	parentKey: string | null,
	role: "user" | "assistant",
	createdAt: number,
	overrides: Partial<ImportMessage> = {},
): ImportMessage {
	return {
		key,
		parentKey,
		role,
		content: text(`${role} ${key}`),
		createdAt,
		...overrides,
	};
}

// u1 → a1 → { u2 (2000) → a2, u2b (1500) → a2b }, u2b listed after u2.
const tree: ImportMessage[] = [
	message("u1", null, "user", 1000),
	message("a1", "u1", "assistant", 1100, { model: "gpt-4o" }),
	message("u2", "a1", "user", 2000),
	message("u2b", "a1", "user", 1500),
	message("a2", "u2", "assistant", 2100, { model: "gpt-4o" }),
	message("a2b", "u2b", "assistant", 1600, { model: "o3" }),
];

function importBody(overrides: Record<string, unknown> = {}) {
	return {
		title: "Imported chat",
		createdAt: 1000,
		updatedAt: 5000,
		source: { service: "chatgpt", id: "conv-1", updatedAt: 6000 },
		messages: tree,
		activeLeafKey: null,
		...overrides,
	};
}

function postImport(body: unknown) {
	return t.json("POST", "/api/conversations/import", body);
}

async function importOk(body: unknown) {
	return expectJson(postImport(body), 201, ImportConversationResultSchema);
}

function count(table: string): number {
	return (
		t.db.$client
			.prepare<[], number>(`SELECT count(*) FROM ${table}`)
			.pluck()
			.get() ?? 0
	);
}

describe("POST /api/conversations/import", () => {
	it("creates the conversation with its tree as given", async () => {
		const project = createProject(t.db, { name: "Imports" });
		const before = Date.now();
		const result = await importOk(
			importBody({ projectId: project.id, activeLeafKey: "a2b" }),
		);
		const after = Date.now();
		const ids = result.messageIds;
		expect(Object.keys(ids).sort()).toEqual(
			["a1", "a2", "a2b", "u1", "u2", "u2b"].sort(),
		);
		const { conversation } = result;
		expect(conversation).toMatchObject({
			title: "Imported chat",
			createdAt: 1000,
			updatedAt: 5000,
			deletedAt: null,
			projectId: project.id,
			source: { service: "chatgpt", id: "conv-1", updatedAt: 6000 },
			activeLeafId: ids.a2b,
			defaultSettings: null,
			running: false,
			unseenResult: null,
		});
		const seenAt = getConversation(t.db, conversation.id)?.seenAt ?? 0;
		expect(seenAt).toBeGreaterThanOrEqual(before);
		expect(seenAt).toBeLessThanOrEqual(after);

		const byId = new Map(conversation.messages.map((m) => [m.id, m]));
		for (const input of tree) {
			expect(byId.get(ids[input.key] ?? "")).toEqual({
				id: ids[input.key],
				conversationId: conversation.id,
				parentId: input.parentKey === null ? null : ids[input.parentKey],
				role: input.role,
				content: input.content,
				createdAt: input.createdAt,
				aside: null,
				importedModel: input.model ?? null,
				generation: null,
			});
		}
		expect(listSiblings(t.db, ids.u2 ?? "").map((m) => m.id)).toEqual([
			ids.u2b,
			ids.u2,
		]);

		const fetched = await expectJson(
			t.request(`/api/conversations/${conversation.id}`),
			200,
			ConversationDetailSchema,
		);
		expect(fetched).toEqual(conversation);
	});

	it("makes the newest leaf outside asides the active leaf by default", async () => {
		const { conversation, messageIds } = await importOk(
			importBody({
				messages: [
					...tree,
					message("x1", "a2", "user", 9000, { aside: { quote: "user" } }),
				],
			}),
		);
		expect(conversation.activeLeafId).toBe(messageIds.a2);
		expect(conversation.messages.find((m) => m.id === messageIds.x1)).toEqual(
			expect.objectContaining({ aside: { quote: "user" } }),
		);
	});

	it("keeps the order of the body between siblings created at the same time", async () => {
		const keys = ["s1", "s2", "s3", "s4", "s5", "s6"];
		// Each followed by a much later reply in the body.
		const { messageIds } = await importOk(
			importBody({
				messages: [
					message("root", null, "user", 1000),
					...keys.flatMap((key) => [
						message(key, "root", "user", 2000),
						message(`${key}-reply`, key, "assistant", 600_000),
					]),
				],
			}),
		);
		expect(listSiblings(t.db, messageIds.s1 ?? "").map((m) => m.id)).toEqual(
			keys.map((key) => messageIds[key]),
		);
	});

	it("imports an empty conversation without an active leaf", async () => {
		const { conversation, messageIds } = await importOk(
			importBody({ messages: [], title: null }),
		);
		expect(conversation).toMatchObject({
			title: null,
			activeLeafId: null,
			messages: [],
		});
		expect(messageIds).toEqual({});
	});

	it("takes files and sources that follow the rules of posted messages", async () => {
		const hash = putBlob(t.db, {
			data: new TextEncoder().encode("notes"),
			mediaType: "text/plain",
		});
		const { conversation } = await importOk(
			importBody({
				messages: [
					message("u1", null, "user", 1000, {
						content: [
							...text("See the file"),
							{
								type: "file",
								blobHash: hash,
								mediaType: "text/plain",
								filename: "notes.txt",
							},
						],
					}),
					message("a1", "u1", "assistant", 1100, {
						content: [
							...text("Answer citeturn0search0"),
							{ type: "source", sourceId: "turn0search0", url: "https://a" },
						],
					}),
				],
			}),
		);
		expect(conversation.messages.map((m) => m.content.length)).toEqual([2, 2]);
	});

	describe("creates nothing when a check fails", () => {
		const missing = "0".repeat(64);
		const cases: [string, Record<string, unknown>, number, string][] = [
			[
				"a duplicate key",
				{
					messages: [
						message("u1", null, "user", 1),
						message("u1", null, "user", 2),
					],
				},
				400,
				"validation_error",
			],
			[
				"an unknown parent",
				{ messages: [message("u1", "nope", "user", 1)] },
				400,
				"validation_error",
			],
			[
				"a parent listed later",
				{
					messages: [
						message("a1", "u1", "assistant", 2),
						message("u1", null, "user", 1),
					],
				},
				400,
				"validation_error",
			],
			[
				"a time that a Date cannot hold",
				{ messages: [message("u1", null, "user", 8.64e15 + 1)] },
				400,
				"validation_error",
			],
			[
				"an unknown active leaf",
				{ activeLeafKey: "nope" },
				400,
				"validation_error",
			],
			[
				"a model on a user message",
				{ messages: [message("u1", null, "user", 1, { model: "gpt-4o" })] },
				400,
				"validation_error",
			],
			[
				"a file part with a missing blob",
				{
					messages: [
						...tree,
						message("u3", "a2", "user", 3000, {
							content: [
								{ type: "file", blobHash: missing, mediaType: "image/png" },
							],
						}),
					],
				},
				400,
				"invalid_reference",
			],
			[
				"a tool result with a missing blob",
				{
					messages: [
						message("u1", null, "user", 1),
						message("a1", "u1", "assistant", 2, {
							content: [
								{
									type: "tool-result",
									toolCallId: "c1",
									toolName: "web_fetch",
									isError: false,
									output: {},
									body: { blobHash: missing, mediaType: "text/plain" },
								},
							],
						}),
					],
				},
				400,
				"invalid_reference",
			],
			[
				"a source part on a user message",
				{
					messages: [
						message("u1", null, "user", 1, {
							content: [{ type: "source", sourceId: "s", title: "T" }],
						}),
					],
				},
				400,
				"invalid_sources",
			],
			[
				"two sources with the same id",
				{
					messages: [
						...tree,
						message("a3", "u2", "assistant", 3000, {
							content: [
								{ type: "source", sourceId: "s", title: "T" },
								{ type: "source", sourceId: "s", title: "U" },
							],
						}),
					],
				},
				400,
				"invalid_sources",
			],
			[
				"an aside at the root",
				{
					messages: [message("u1", null, "user", 1, { aside: { quote: "q" } })],
				},
				400,
				"invalid_aside",
			],
			[
				"an aside under a user message",
				{
					messages: [
						message("u1", null, "user", 1),
						message("u2", "u1", "user", 2, { aside: { quote: "q" } }),
					],
				},
				400,
				"invalid_aside",
			],
			[
				"an active leaf inside an aside",
				{
					messages: [
						...tree,
						message("x1", "a2", "user", 3000, { aside: { quote: "q" } }),
						message("x2", "x1", "assistant", 3100),
					],
					activeLeafKey: "x2",
				},
				400,
				"invalid_aside",
			],
			[
				"a project that does not exist",
				{ projectId: "nope" },
				400,
				"invalid_reference",
			],
		];
		it.each(cases)("%s", async (_name, overrides, status, code) => {
			await expectError(postImport(importBody(overrides)), status, code);
			expect(count("conversations")).toBe(0);
			expect(count("messages")).toBe(0);
			expect(count("search_documents")).toBe(0);
		});

		it("a project in the trash", async () => {
			const project = createProject(t.db, { name: "Old" });
			trashProject(t.db, project.id);
			await expectError(
				postImport(importBody({ projectId: project.id })),
				400,
				"invalid_reference",
			);
			expect(count("conversations")).toBe(0);
		});
	});

	it("refuses a source imported before, until that conversation is purged", async () => {
		const first = await importOk(importBody());
		const id = first.conversation.id;
		const again = await expectError(
			postImport(importBody({ title: "Again" })),
			409,
			"already_imported",
		);
		expect(again.details).toEqual({ conversationId: id });

		expect((await t.json("DELETE", `/api/conversations/${id}`)).status).toBe(
			200,
		);
		const trashed = await expectError(
			postImport(importBody()),
			409,
			"already_imported",
		);
		expect(trashed.details).toEqual({ conversationId: id });
		expect(count("conversations")).toBe(1);

		expect(
			(await t.json("POST", `/api/conversations/${id}/purge`)).status,
		).toBe(204);
		const reimported = await importOk(importBody());
		expect(reimported.conversation.id).not.toBe(id);
	});

	it("refuses a body over the limit with 413", async () => {
		const error = await expectError(
			postImport(
				importBody({
					messages: [
						message("u1", null, "user", 1, {
							content: text("x".repeat(IMPORT_MAX_BYTES)),
						}),
					],
				}),
			),
			413,
			"payload_too_large",
		);
		expect(error.message).toMatch(/^The request exceeds/);
		expect(count("conversations")).toBe(0);
	});

	it("takes the same ID from another service", async () => {
		await importOk(importBody());
		await importOk(
			importBody({
				source: { service: "claude", id: "conv-1", updatedAt: null },
			}),
		);
		expect(count("conversations")).toBe(2);
	});

	it("publishes one conversation event, and a project event for a project", async () => {
		const events = await followEvents(t);
		const plain = await importOk(importBody());
		expect(await events.received()).toEqual([
			{ type: "conversation", id: plain.conversation.id, detail: true },
		]);
		const project = createProject(t.db, { name: "Imports" });
		const inProject = await importOk(
			importBody({
				projectId: project.id,
				source: { service: "chatgpt", id: "conv-2", updatedAt: null },
			}),
		);
		expect(await events.received()).toEqual([
			{ type: "conversation", id: inProject.conversation.id, detail: true },
			{ type: "project", projectId: project.id },
		]);
		await events.close();
	});

	it("starts no title generation", async () => {
		const { conversation } = await importOk(importBody({ title: null }));
		await t.runner.idle();
		expect(t.llm.streams).toEqual([]);
		expect(count("generations")).toBe(0);
		expect(getConversation(t.db, conversation.id)?.title).toBeNull();
	});

	it("makes the conversation searchable", async () => {
		const { conversation, messageIds } = await importOk(
			importBody({
				messages: [
					message("u1", null, "user", 1000, {
						content: text("Where is the lighthouse?"),
					}),
				],
			}),
		);
		const page = await expectJson(
			t.request("/api/search?q=lighthouse"),
			200,
			SearchPageSchema,
		);
		expect(page.items.map((item) => item.conversation.id)).toEqual([
			conversation.id,
		]);
		expect(page.items[0]?.hits.map((hit) => hit.messageId)).toEqual([
			messageIds.u1,
		]);
		const byTitle = await expectJson(
			t.request("/api/search?q=Imported"),
			200,
			SearchPageSchema,
		);
		expect(byTitle.items.map((item) => item.conversation.id)).toEqual([
			conversation.id,
		]);
	});

	it("lets a user message be posted under an imported reply and answered", async () => {
		const { conversation, messageIds } = await importOk(importBody());
		const posted = await expectJson(
			t.json("POST", `/api/conversations/${conversation.id}/messages`, {
				parentId: messageIds.a2,
				message: { role: "user", content: text("And then?") },
				generate: {},
			}),
			201,
			PostMessagesResultSchema,
		);
		const stream = await t.nextStream();
		expect(
			stream.request.messages.map((m) =>
				m.content.flatMap((part) => (part.type === "text" ? [part.text] : [])),
			),
		).toEqual([
			["user u1"],
			["assistant a1"],
			["user u2"],
			["assistant a2"],
			["And then?"],
		]);
		stream.text("Then this.");
		stream.finish();
		await t.runner.idle();

		const detail = await expectJson(
			t.request(`/api/conversations/${conversation.id}`),
			200,
			ConversationDetailSchema,
		);
		const reply = detail.messages.find(
			(m) => m.id === posted.generation?.messageId,
		);
		expect(reply).toMatchObject({
			content: text("Then this."),
			importedModel: null,
			generation: { status: "complete" },
		});
		expect(detail.activeLeafId).toBe(reply?.id);
	});
});

describe("GET /api/conversations by source", () => {
	async function importFrom(service: string, id: string, updatedAt: number) {
		const { conversation } = await importOk(
			importBody({
				updatedAt,
				messages: [],
				source: { service, id, updatedAt: null },
			}),
		);
		return conversation.id;
	}

	function list(query: string) {
		return expectJson(
			t.request(`/api/conversations?${query}`),
			200,
			ConversationPageSchema,
		);
	}

	it("keeps the conversations of a service or of one source, with cursors for them", async () => {
		createConversation(t.db, { title: "Made here" });
		const a = await importFrom("chatgpt", "a", 3000);
		const b = await importFrom("chatgpt", "b", 2000);
		const other = await importFrom("claude", "a", 4000);

		const all = await list("sourceService=chatgpt");
		expect(all.items.map((item) => item.id)).toEqual([a, b]);
		expect(all.items[0]?.source).toEqual({
			service: "chatgpt",
			id: "a",
			updatedAt: null,
		});
		expect(
			(await list("sourceService=chatgpt&sourceId=a")).items.map((i) => i.id),
		).toEqual([a]);
		expect((await list("sourceService=claude")).items.map((i) => i.id)).toEqual(
			[other],
		);

		const page1 = await list("sourceService=chatgpt&limit=1");
		expect(page1.items.map((item) => item.id)).toEqual([a]);
		const cursor = page1.nextCursor ?? "";
		const page2 = await list(`sourceService=chatgpt&limit=1&cursor=${cursor}`);
		expect(page2.items.map((item) => item.id)).toEqual([b]);
		expect(page2.nextCursor).toBeNull();
		await expectError(
			t.request(`/api/conversations?sourceService=claude&cursor=${cursor}`),
			400,
			"invalid_cursor",
		);
		await expectError(
			t.request(
				`/api/conversations?sourceService=chatgpt&sourceId=a&cursor=${cursor}`,
			),
			400,
			"invalid_cursor",
		);
	});

	it("refuses sourceId without sourceService", async () => {
		await expectError(
			t.request("/api/conversations?sourceId=a"),
			400,
			"validation_error",
		);
	});

	it("finds conversations in the trash with state=all", async () => {
		const project = createProject(t.db, { name: "Imports" });
		const trashed = await importFrom("chatgpt", "a", 3000);
		await t.json("DELETE", `/api/conversations/${trashed}`);
		const { conversation } = await importOk(
			importBody({
				projectId: project.id,
				messages: [],
				source: { service: "chatgpt", id: "b", updatedAt: null },
			}),
		);
		trashProject(t.db, project.id);

		expect((await list("sourceService=chatgpt")).items).toEqual([]);
		expect(
			(await list("state=all&sourceService=chatgpt&sourceId=a")).items.map(
				(i) => i.id,
			),
		).toEqual([trashed]);
		expect(
			(await list("state=all&sourceService=chatgpt&sourceId=b")).items.map(
				(i) => i.id,
			),
		).toEqual([conversation.id]);
	});
});
