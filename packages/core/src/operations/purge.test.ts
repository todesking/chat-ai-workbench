import type { AppEvent, Config, MessageContent } from "@caw/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getBlob, putBlob } from "../db/blobs.ts";
import {
	createConversation,
	getConversation,
	softDeleteConversation,
} from "../db/conversations.ts";
import { type Db, openMemoryDatabase } from "../db/database.ts";
import { RepositoryError } from "../db/errors.ts";
import { addMessage } from "../db/messages.ts";
import {
	createProject,
	createProjectDocument,
	requireProject,
	trashProject,
} from "../db/projects.ts";
import type { GenerationRunner } from "../generation/runner.ts";
import {
	type MockLlm,
	mockLlm,
	settle,
	testProviders,
} from "../generation/test-helpers.ts";
import type { Operations } from "./operations.ts";
import { runnerWithOperations } from "./test-helpers.ts";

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
let operations: Operations;
let events: AppEvent[];
let warn: ReturnType<typeof vi.fn<(message: string) => void>>;

beforeEach(() => {
	db = openMemoryDatabase();
	llm = mockLlm();
	events = [];
	warn = vi.fn<(message: string) => void>();
	({ runner, ...operations } = runnerWithOperations({
		db,
		config: { getConfig: () => structuredClone(config) },
		providers: testProviders(() => config),
		streamLlm: llm.streamLlm,
		events: { publish: (event) => events.push(event) },
		logger: { warn },
	}));
});

afterEach(async () => {
	await runner.close();
	db.$client.close();
});

function text(value: string): MessageContent {
	return [{ type: "text", text: value }];
}

function count(table: string): number {
	const row = db.$client.prepare(`SELECT count(*) AS n FROM ${table}`).get();
	return typeof row === "object" && row !== null && "n" in row
		? Number(row.n)
		: Number.NaN;
}

function send(conversationId: string, parentId: string | null = null) {
	const result = operations.conversations.postMessages({
		conversationId,
		parentId,
		message: { role: "user", content: text("Q") },
		generate: {},
	});
	if (result.generation === undefined) throw new Error("no generation");
	return result.generation;
}

function blob(value: string): string {
	return putBlob(db, {
		data: new TextEncoder().encode(value),
		mediaType: "text/plain",
	});
}

function toolResult(body: string, raw: string): MessageContent {
	return [
		{
			type: "tool-result",
			toolCallId: "call_1",
			toolName: "web_fetch",
			isError: false,
			output: {},
			body: { blobHash: body, mediaType: "text/markdown" },
			raw: { blobHash: raw, mediaType: "text/html" },
		},
	];
}

// A conversation whose messages refer to the given blobs.
function conversationWithBlobs(blobs: {
	file: string;
	body: string;
	raw: string;
}): string {
	const { id } = createConversation(db, { title: "Chat" });
	addMessage(db, {
		conversationId: id,
		parentId: null,
		role: "user",
		content: [
			...text("Q"),
			{ type: "file", blobHash: blobs.file, mediaType: "text/plain" },
		],
	});
	addMessage(db, {
		conversationId: id,
		parentId: null,
		role: "assistant",
		content: toolResult(blobs.body, blobs.raw),
	});
	return id;
}

describe("Conversations.purge", () => {
	it("aborts the running reply and title generation before deleting", async () => {
		const { id } = createConversation(db);
		const first = send(id);
		const reply = await llm.next();
		reply.text("A");
		reply.finish();
		await runner.wait(first.id);
		// The untitled conversation got a title generation, still running.
		const title = await llm.next();
		title.text("Partial");
		const second = send(id);
		const running = await llm.next();
		running.text("Partial");
		await settle();
		expect(runner.isRunning(second.id)).toBe(true);
		softDeleteConversation(db, id);
		events.length = 0;

		await operations.conversations.purge(id);

		expect(title.closed && running.closed).toBe(true);
		expect(runner.isRunning(second.id)).toBe(false);
		expect(getConversation(db, id)).toBeUndefined();
		for (const table of [
			"messages",
			"generations",
			"generation_llm_calls",
			"generation_requests",
			"generation_attempts",
			"generation_response_chunks",
			"generation_tool_runs",
			"search_documents",
		]) {
			expect(count(table)).toBe(0);
		}
		expect(warn).not.toHaveBeenCalled();
		expect(events).toContainEqual({ type: "conversation", id, detail: true });
		expect(() =>
			runner.subscribe(second.id, { onEvent() {}, onEnd() {} }),
		).toThrow(expect.objectContaining({ code: "not_found" }));
	});

	it("also aborts generations started while waiting", async () => {
		const { id } = createConversation(db, { title: "Chat" });
		const first = send(id);
		await llm.next();
		softDeleteConversation(db, id);

		const purged = operations.conversations.purge(id);
		const late = send(id);
		await purged;

		expect(runner.isRunning(first.id) || runner.isRunning(late.id)).toBe(false);
		expect(getConversation(db, id)).toBeUndefined();
		expect(count("generations")).toBe(0);
		expect(warn).not.toHaveBeenCalled();
	});

	it("lets no generation start between the last check and the deletion", async () => {
		// The post comes a different number of microtasks after the running
		// generation ended, so that some come right around the deletion.
		for (let ticks = 0; ticks < 20; ticks++) {
			const { id } = createConversation(db, { title: "Chat" });
			const first = send(id);
			await llm.next();
			softDeleteConversation(db, id);
			let late: string | undefined;
			const posted = runner.wait(first.id).then(async () => {
				for (let i = 0; i < ticks; i++) await Promise.resolve();
				if (getConversation(db, id) !== undefined) late = send(id).id;
			});

			await operations.conversations.purge(id);
			expect(late !== undefined && runner.isRunning(late)).toBe(false);
			await posted;

			expect(count("generations")).toBe(0);
		}
		expect(warn).not.toHaveBeenCalled();
	});

	it("refuses conversations out of the trash without aborting", async () => {
		const { id } = createConversation(db, { title: "Chat" });
		const generation = send(id);
		await llm.next();

		await expect(operations.conversations.purge(id)).rejects.toThrow(
			expect.objectContaining({
				constructor: RepositoryError,
				code: "not_deleted",
			}),
		);
		expect(runner.isRunning(generation.id)).toBe(true);
		await expect(operations.conversations.purge("missing")).rejects.toThrow(
			expect.objectContaining({ code: "not_found" }),
		);
	});

	it("deletes the blobs only the purged conversation used", async () => {
		const shared = { file: blob("file"), body: blob("body"), raw: blob("raw") };
		const own = {
			file: blob("own file"),
			body: blob("own body"),
			raw: blob("own raw"),
		};
		const purged = conversationWithBlobs(own);
		addMessage(db, {
			conversationId: purged,
			parentId: null,
			role: "assistant",
			content: toolResult(shared.body, shared.raw),
		});
		addMessage(db, {
			conversationId: purged,
			parentId: null,
			role: "user",
			content: [
				{ type: "file", blobHash: shared.file, mediaType: "text/plain" },
			],
		});
		conversationWithBlobs(shared);
		softDeleteConversation(db, purged);

		await operations.conversations.purge(purged);

		for (const hash of Object.values(shared)) {
			expect(getBlob(db, hash)).toBeDefined();
		}
		for (const hash of Object.values(own)) {
			expect(getBlob(db, hash)).toBeUndefined();
		}
	});

	it("deletes the blobs once generations of other conversations end", async () => {
		const own = { file: blob("f"), body: blob("b"), raw: blob("r") };
		const purged = conversationWithBlobs(own);
		const other = createConversation(db, { title: "Other" }).id;
		const generation = send(other);
		const stream = await llm.next();
		softDeleteConversation(db, purged);

		await operations.conversations.purge(purged);
		await settle();

		expect(getConversation(db, purged)).toBeUndefined();
		expect(getBlob(db, own.body)).toBeDefined();

		stream.text("Done");
		stream.finish();
		await runner.wait(generation.id);
		await settle();

		expect(getBlob(db, own.body)).toBeUndefined();
		expect(getBlob(db, own.file)).toBeUndefined();
	});
});

describe("Projects.purge", () => {
	it("aborts the running generations of its conversations before deleting", async () => {
		const project = createProject(db, { name: "P" });
		const { id } = createConversation(db, { projectId: project.id });
		const first = send(id);
		const reply = await llm.next();
		reply.text("A");
		reply.finish();
		await runner.wait(first.id);
		// The untitled conversation got a title generation, still running.
		const title = await llm.next();
		title.text("Partial");
		const second = send(id);
		const running = await llm.next();
		running.text("Partial");
		const other = createConversation(db, { title: "Other" }).id;
		const elsewhere = send(other);
		const otherStream = await llm.next();
		const hash = blob("document");
		createProjectDocument(db, {
			projectId: project.id,
			name: "doc",
			mediaType: "text/plain",
			fileHash: hash,
			textHash: hash,
			textChars: 8,
		});
		await settle();
		trashProject(db, project.id);
		expect(runner.isRunning(second.id)).toBe(true);
		events.length = 0;

		await operations.projects.purge(project.id);

		expect(title.closed && running.closed).toBe(true);
		expect(otherStream.closed).toBe(false);
		expect(runner.isRunning(elsewhere.id)).toBe(true);
		expect(() => requireProject(db, project.id)).toThrow(
			expect.objectContaining({ code: "not_found" }),
		);
		expect(getConversation(db, id)).toBeUndefined();
		expect(count("project_documents")).toBe(0);
		expect(
			db.$client
				.prepare(
					"SELECT count(*) AS n FROM generations WHERE conversation_id = ?",
				)
				.pluck()
				.get(id),
		).toBe(0);
		expect(warn).not.toHaveBeenCalled();
		expect(events).toContainEqual({ type: "conversation", id, detail: true });
		expect(events).toContainEqual({ type: "project", projectId: project.id });
		expect(() =>
			runner.subscribe(second.id, { onEvent() {}, onEnd() {} }),
		).toThrow(expect.objectContaining({ code: "not_found" }));

		// The document's blob goes once the other generation ends.
		expect(getBlob(db, hash)).toBeDefined();
		otherStream.text("Done");
		otherStream.finish();
		await runner.wait(elsewhere.id);
		await settle();
		expect(getBlob(db, hash)).toBeUndefined();
	});

	it("also aborts generations started while waiting", async () => {
		const project = createProject(db, { name: "P" });
		const { id } = createConversation(db, {
			title: "Chat",
			projectId: project.id,
		});
		const first = send(id);
		await llm.next();
		trashProject(db, project.id);

		const purged = operations.projects.purge(project.id);
		const late = send(id);
		await purged;

		expect(runner.isRunning(first.id) || runner.isRunning(late.id)).toBe(false);
		expect(getConversation(db, id)).toBeUndefined();
		expect(count("generations")).toBe(0);
		expect(warn).not.toHaveBeenCalled();
	});

	it("publishes its conversations, then the project", async () => {
		const project = createProject(db, { name: "P" });
		const ids = ["A", "B"].map(
			(title) => createConversation(db, { title, projectId: project.id }).id,
		);
		trashProject(db, project.id);

		await operations.projects.purge(project.id);

		expect(events).toHaveLength(3);
		expect(events.slice(0, 2)).toEqual(
			expect.arrayContaining(
				ids.map((id) => ({ type: "conversation", id, detail: true })),
			),
		);
		expect(events[2]).toEqual({ type: "project", projectId: project.id });
	});

	it("refuses projects out of the trash without aborting", async () => {
		const project = createProject(db, { name: "P" });
		const { id } = createConversation(db, {
			title: "Chat",
			projectId: project.id,
		});
		const generation = send(id);
		await llm.next();
		events.length = 0;

		await expect(operations.projects.purge(project.id)).rejects.toThrow(
			expect.objectContaining({
				constructor: RepositoryError,
				code: "not_deleted",
			}),
		);
		expect(runner.isRunning(generation.id)).toBe(true);
		expect(getConversation(db, id)).toBeDefined();
		expect(events).toEqual([]);
		await expect(operations.projects.purge("missing")).rejects.toThrow(
			expect.objectContaining({ code: "not_found" }),
		);
	});
});

describe("UnusedBlobs", () => {
	it("logs a failure instead of throwing", async () => {
		blob("unused");
		db.$client.exec(
			"CREATE TRIGGER blobs_keep BEFORE DELETE ON blobs BEGIN SELECT RAISE(ABORT, 'kept'); END",
		);

		await operations.unusedBlobs.delete();

		expect(count("blobs")).toBe(1);
		expect(warn).toHaveBeenCalledWith(
			expect.stringContaining("Failed to delete unused blobs"),
		);
	});

	it("deletes once for the calls made while a generation runs", async () => {
		const { id } = createConversation(db, { title: "Chat" });
		const generation = send(id);
		const stream = await llm.next();
		const whenIdle = vi.spyOn(runner, "whenIdle");
		blob("unused");
		const deletions = [
			operations.unusedBlobs.delete(),
			operations.unusedBlobs.delete(),
		];
		blob("also unused");
		await settle();
		expect(count("blobs")).toBe(2);

		stream.finish();
		await runner.wait(generation.id);
		await Promise.all(deletions);

		expect(count("blobs")).toBe(0);
		expect(whenIdle).toHaveBeenCalledTimes(1);
		blob("later");
		await operations.unusedBlobs.delete();
		expect(count("blobs")).toBe(0);
	});

	it("deletes on every call while no generation runs", () => {
		blob("first");
		void operations.unusedBlobs.delete();
		expect(count("blobs")).toBe(0);
		blob("second");
		void operations.unusedBlobs.delete();
		expect(count("blobs")).toBe(0);
	});

	it("does nothing after the runner closed", async () => {
		const { id } = createConversation(db, { title: "Chat" });
		send(id);
		await llm.next();
		blob("unused");
		const deletion = operations.unusedBlobs.delete();

		await runner.close();
		await deletion;

		expect(count("blobs")).toBe(1);
	});
});
