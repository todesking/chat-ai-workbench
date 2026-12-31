import {
	type Config,
	citeMarker,
	type JsonObject,
	type ProjectContext,
} from "@caw/shared";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as z from "zod";
import { CITATION_INSTRUCTIONS } from "../context/citation-instructions.ts";
import { getBlob } from "../db/blobs.ts";
import { createConversation, updateConversation } from "../db/conversations.ts";
import { type Db, openMemoryDatabase } from "../db/database.ts";
import { getGeneration } from "../db/generations.ts";
import { getMessage } from "../db/messages.ts";
import { createProject, updateProject } from "../db/projects.ts";
import { generations } from "../db/schema.ts";
import { getLlmCallsWithContext } from "../db/test-helpers.ts";
import type { Conversations } from "../operations/conversations.ts";
import { runnerWithOperations } from "../operations/test-helpers.ts";
import {
	changeProjectDocumentType,
	createTextProjectDocument,
} from "../projects/documents.ts";
import { createToolRegistry } from "../tools/registry.ts";
import { defineTool } from "../tools/types.ts";
import type { GenerationRunner } from "./runner.ts";
import { type MockLlm, mockLlm, testProviders } from "./test-helpers.ts";

const config: Config = {
	providers: {
		mock: { type: "openai-compatible", baseURL: "http://llm.test/v1" },
	},
	presets: [
		{
			id: "preset-1",
			name: "Default",
			settings: { provider: "mock", model: "model-1", system: "Be brief." },
		},
		{
			id: "title-preset",
			name: "Titles",
			settings: { provider: "mock", model: "small", system: "Name it." },
		},
	],
	defaultPresetId: "preset-1",
	titleGeneration: { presetId: "title-preset" },
};

const echoTool = defineTool({
	name: "echo",
	description: "Echoes the text.",
	inputSchema: z.strictObject({ text: z.string() }),
	optionsSchema: z.strictObject({}),
	async execute(input) {
		return { output: { echo: input.text } };
	},
});

let db: Db;
let llm: MockLlm;
let runner: GenerationRunner;
let conversations: Conversations;
let clock: number;
let projectId: string;

beforeEach(() => {
	vi.useFakeTimers({
		toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
	});
	db = openMemoryDatabase();
	llm = mockLlm();
	clock = 1000;
	({ runner, conversations } = runnerWithOperations({
		db,
		config: { getConfig: () => structuredClone(config) },
		providers: testProviders(() => config),
		streamLlm: llm.streamLlm,
		tools: createToolRegistry([echoTool]),
		now: () => ++clock,
		logger: { warn: () => {} },
	}));
	projectId = createProject(db, {
		name: "Research",
		instructions: "Cite the documents.",
	}).id;
});

afterEach(async () => {
	await runner.close();
	db.$client.close();
	vi.useRealTimers();
});

function text(value: string) {
	return [{ type: "text" as const, text: value }];
}

function conversation(inProject = true, title: string | null = "Chat") {
	return createConversation(db, {
		title,
		...(inProject ? { projectId } : {}),
	}).id;
}

function post(
	conversationId: string,
	options: {
		parentId?: string | null;
		patch?: JsonObject;
		aside?: string;
	} = {},
) {
	const result = conversations.postMessages({
		conversationId,
		parentId: options.parentId ?? null,
		message: {
			role: "user",
			content: text("Q"),
			...(options.aside === undefined
				? {}
				: { aside: { quote: options.aside } }),
		},
		generate: { patch: options.patch ?? {} },
	});
	if (result.generation === undefined) throw new Error("no generation");
	return result.generation;
}

function addDocument(name: string, value: string, project = projectId) {
	return createTextProjectDocument(db, {
		projectId: project,
		name,
		text: value,
		mediaType: "text/plain",
	});
}

function catalog(lines: string[]): string {
	return [
		"<project_documents>",
		"The project has these documents. Search them with search_project_documents and read them with read_project_document.",
		...lines,
		"</project_documents>",
	].join("\n");
}

const NAME = "<project_name>\nResearch\n</project_name>";
const INSTRUCTIONS =
	"<project_instructions>\nCite the documents.\n</project_instructions>";

describe("the project context of replies", () => {
	it("adds the instructions and the documents to the system prompt and records them", async () => {
		const notes = addDocument("Notes", "alpha beta");
		const conversationId = conversation();
		const { id } = post(conversationId);
		const stream = await llm.next();
		expect(stream.request.settings.system).toBe(
			[
				"Be brief.",
				NAME,
				INSTRUCTIONS,
				catalog([`- ${notes.id}: Notes (text/plain, 10 chars)`]),
				CITATION_INSTRUCTIONS,
			].join("\n\n"),
		);
		const expected: ProjectContext = {
			projectId,
			name: "Research",
			instructions: "Cite the documents.",
			documents: [
				{ id: notes.id, name: "Notes", mediaType: "text/plain", chars: 10 },
			],
			tools: ["search_project_documents", "read_project_document"],
		};
		// Recorded at the start, before the reply ends.
		expect(getGeneration(db, id)?.projectContext).toEqual(expected);
		stream.text("A");
		stream.finish();
		await runner.wait(id);
		const generation = getGeneration(db, id);
		expect(generation?.projectContext).toEqual(expected);
		expect(getLlmCallsWithContext(db, id)[0]?.context.system).toEqual([
			{ source: "settings", text: "Be brief." },
			{ source: "project_name", text: NAME },
			{ source: "project_instructions", text: INSTRUCTIONS },
			{
				source: "project_documents",
				text: catalog([`- ${notes.id}: Notes (text/plain, 10 chars)`]),
			},
			{ source: "citations", text: CITATION_INSTRUCTIONS },
		]);
		// The snapshot keeps the settings' own system prompt.
		expect(generation?.settings.system).toBe("Be brief.");
	});

	it("gives the name alone without instructions and documents", async () => {
		updateProject(db, projectId, { instructions: null });
		const { id } = post(conversation());
		const stream = await llm.next();
		expect(stream.request.settings.system).toBe(`Be brief.\n\n${NAME}`);
		expect(stream.request.tools).toBeUndefined();
		stream.text("A");
		stream.finish();
		await runner.wait(id);
		expect(getGeneration(db, id)?.projectContext).toEqual({
			projectId,
			name: "Research",
			instructions: null,
			documents: [],
			tools: [],
		});
	});

	it("lists the documents with the types they were changed to", async () => {
		const notes = addDocument("Notes", "text");
		changeProjectDocumentType(db, projectId, notes.id, "text/markdown");
		const { id } = post(conversation());
		const stream = await llm.next();
		expect(stream.request.settings.system).toContain(
			catalog([`- ${notes.id}: Notes (text/markdown, 4 chars)`]),
		);
		stream.finish();
		await runner.wait(id);
		expect(getGeneration(db, id)?.projectContext?.documents).toEqual([
			{ id: notes.id, name: "Notes", mediaType: "text/markdown", chars: 4 },
		]);
	});

	it("leaves out blank instructions", async () => {
		updateProject(db, projectId, { instructions: "  \n" });
		const notes = addDocument("Notes", "text");
		const { id } = post(conversation(), { patch: { system: null } });
		const stream = await llm.next();
		expect(stream.request.settings.system).toBe(
			[
				NAME,
				catalog([`- ${notes.id}: Notes (text/plain, 4 chars)`]),
				CITATION_INSTRUCTIONS,
			].join("\n\n"),
		);
		stream.finish();
		await runner.wait(id);
		expect(getGeneration(db, id)?.projectContext?.instructions).toBeNull();
	});

	it("sends the name and the instructions without a system prompt in the settings", async () => {
		const { id } = post(conversation(), { patch: { system: null } });
		const stream = await llm.next();
		expect(stream.request.settings.system).toBe(`${NAME}\n\n${INSTRUCTIONS}`);
		stream.finish();
		await runner.wait(id);
	});

	it("adds nothing outside projects nor to title generations", async () => {
		addDocument("Notes", "text");
		const outside = post(conversation(false));
		const stream = await llm.next();
		expect(stream.request.settings.system).toBe("Be brief.");
		expect(stream.request.tools).toBeUndefined();
		stream.text("A");
		stream.finish();
		await runner.wait(outside.id);
		expect(getGeneration(db, outside.id)?.projectContext).toBeNull();

		const untitled = conversation(true, null);
		const reply = post(untitled);
		const replyStream = await llm.next();
		replyStream.text("A");
		replyStream.finish();
		await runner.wait(reply.id);
		const titleStream = await llm.next();
		expect(titleStream.request.settings.system).toBe("Name it.");
		expect(titleStream.request.tools).toBeUndefined();
		titleStream.text("Title");
		titleStream.finish();
		await runner.idle();
		const titles = db
			.select()
			.from(generations)
			.where(eq(generations.purpose, "title"))
			.all();
		expect(titles.map((title) => title.projectContext)).toEqual([null]);
		expect(
			titles.map(({ id }) => getLlmCallsWithContext(db, id)[0]?.context.system),
		).toEqual([[{ source: "settings", text: "Name it." }]]);
	});

	it("uses the project as it is when the reply starts", async () => {
		const conversationId = conversation();
		const first = post(conversationId);
		const firstStream = await llm.next();
		firstStream.text("A");
		firstStream.finish();
		await runner.wait(first.id);
		updateProject(db, projectId, { name: "Renamed", instructions: "New." });
		const second = post(conversationId, {
			parentId: first.assistantMessageId,
		});
		const stream = await llm.next();
		expect(stream.request.settings.system).toBe(
			[
				"Be brief.",
				"<project_name>\nRenamed\n</project_name>",
				"<project_instructions>\nNew.\n</project_instructions>",
			].join("\n\n"),
		);
		stream.finish();
		await runner.wait(second.id);
		expect(getGeneration(db, second.id)?.projectContext?.name).toBe("Renamed");
		// The recorded context keeps the name it was given.
		expect(
			getLlmCallsWithContext(db, first.id)[0]?.context.system[1]?.text,
		).toBe(NAME);

		updateConversation(db, conversationId, { projectId: null });
		const third = post(conversationId, {
			parentId: second.assistantMessageId,
		});
		const outside = await llm.next();
		expect(outside.request.settings.system).toBe("Be brief.");
		outside.finish();
		await runner.wait(third.id);
		expect(getGeneration(db, third.id)?.projectContext).toBeNull();
	});

	it("adds the context to replies inside an aside", async () => {
		const notes = addDocument("Notes", "text");
		const conversationId = conversation();
		const first = post(conversationId);
		const firstStream = await llm.next();
		firstStream.text("A");
		firstStream.finish();
		await runner.wait(first.id);
		const aside = post(conversationId, {
			parentId: first.assistantMessageId,
			aside: "A",
		});
		const stream = await llm.next();
		expect(stream.request.settings.system).toBe(
			[
				"Be brief.",
				NAME,
				INSTRUCTIONS,
				catalog([`- ${notes.id}: Notes (text/plain, 4 chars)`]),
				CITATION_INSTRUCTIONS,
			].join("\n\n"),
		);
		expect(stream.request.tools?.map((tool) => tool.name)).toEqual([
			"search_project_documents",
			"read_project_document",
		]);
		stream.finish();
		await runner.wait(aside.id);
		expect(getGeneration(db, aside.id)?.projectContext?.projectId).toBe(
			projectId,
		);
	});
});

describe("the project document tools", () => {
	it("passes the document tools with the settings' tools and runs their calls", async () => {
		const notes = addDocument("Notes", "first line\nthe answer is 42");
		const { id, assistantMessageId } = post(conversation(), {
			patch: { tools: { echo: {} } },
		});
		const first = await llm.next();
		expect(first.request.tools?.map((tool) => tool.name)).toEqual([
			"echo",
			"search_project_documents",
			"read_project_document",
		]);
		expect(first.request.toolChoice).toBe("auto");
		first.toolCall("call_1", "search_project_documents", { query: "answer" });
		first.toolCall("call_2", "read_project_document", {
			documentId: notes.id,
		});
		first.toolCall("call_3", "echo", { text: "hi" });
		first.finish("tool-calls");

		const second = await llm.next();
		expect(second.request.tools).toEqual(first.request.tools);
		second.text("Done");
		second.finish();
		await runner.wait(id);

		const content = getMessage(db, assistantMessageId)?.content ?? [];
		const results = content.filter((part) => part.type === "tool-result");
		expect(results).toEqual([
			{
				type: "tool-result",
				toolCallId: "call_1",
				toolName: "search_project_documents",
				isError: false,
				output: {
					query: "answer",
					results: [
						{
							documentId: notes.id,
							name: "Notes",
							offset: 15,
							snippet: "first line\nthe answer is 42",
							citationMarker: citeMarker(["turn0file0"]),
						},
					],
				},
				sources: [
					{
						sourceId: "turn0file0",
						title: "Notes",
						snippet: "first line\nthe answer is 42",
					},
				],
			},
			{
				type: "tool-result",
				toolCallId: "call_2",
				toolName: "read_project_document",
				isError: false,
				output: {
					documentId: notes.id,
					name: "Notes",
					offset: 0,
					totalChars: 27,
				},
				body: { blobHash: expect.any(String), mediaType: "text/plain" },
				sources: [{ sourceId: "turn1file0", title: "Notes" }],
			},
			{
				type: "tool-result",
				toolCallId: "call_3",
				toolName: "echo",
				isError: false,
				output: { echo: "hi" },
			},
		]);
		const body = results[1]?.type === "tool-result" ? results[1].body : null;
		expect(
			new TextDecoder().decode(getBlob(db, body?.blobHash ?? "")?.data),
		).toBe(
			`Citation Marker: ${citeMarker(["turn1file0"])}\n\nfirst line\nthe answer is 42`,
		);
		// Only the settings' tools have options.
		expect(getGeneration(db, id)?.toolOptions).toEqual({ echo: {} });
	});

	it("runs steps for the document tools without tools in the settings", async () => {
		addDocument("Notes", "the answer is 42");
		const { id } = post(conversation(), { patch: { maxSteps: 2 } });
		const first = await llm.next();
		expect(first.request.toolChoice).toBe("auto");
		first.toolCall("call_1", "search_project_documents", { query: "answer" });
		first.finish("tool-calls");
		const second = await llm.next();
		// The last step allowed by maxSteps.
		expect(second.request.toolChoice).toBe("none");
		second.text("42");
		second.finish();
		await runner.wait(id);
		expect(getGeneration(db, id)).toMatchObject({
			status: "complete",
			toolOptions: null,
		});
	});

	it("defines the document tools called before the conversation left the project", async () => {
		addDocument("Notes", "the answer is 42");
		const conversationId = conversation();
		const inside = post(conversationId);
		const first = await llm.next();
		first.toolCall("call_1", "search_project_documents", { query: "answer" });
		first.finish("tool-calls");
		const second = await llm.next();
		second.text("42");
		second.finish();
		await runner.wait(inside.id);

		updateConversation(db, conversationId, { projectId: null });
		const outside = post(conversationId, {
			parentId: inside.assistantMessageId,
		});
		const stream = await llm.next();
		expect(stream.request.tools).toEqual(
			first.request.tools?.filter(
				(tool) => tool.name === "search_project_documents",
			),
		);
		expect(stream.request.tools).toHaveLength(1);
		expect(stream.request.toolChoice).toBe("none");
		stream.finish();
		await runner.wait(outside.id);
	});

	it("gives not_found for a document of another project", async () => {
		addDocument("Notes", "text");
		const other = createProject(db, { name: "Other" }).id;
		const elsewhere = addDocument("Secret", "secret", other);
		const { id, assistantMessageId } = post(conversation());
		const first = await llm.next();
		first.toolCall("call_1", "read_project_document", {
			documentId: elsewhere.id,
		});
		first.finish("tool-calls");
		const second = await llm.next();
		second.finish();
		await runner.wait(id);
		const result = getMessage(db, assistantMessageId)?.content.find(
			(part) => part.type === "tool-result",
		);
		expect(result).toMatchObject({
			isError: true,
			output: { documentId: elsewhere.id, error: "not_found" },
		});
		expect(result).not.toHaveProperty("body");
	});

	it("treats the document tools as unknown in the settings' tools", async () => {
		addDocument("Notes", "text");
		const { id } = post(conversation(), {
			patch: { tools: { search_project_documents: {} } },
		});
		await runner.wait(id);
		expect(llm.streams).toHaveLength(0);
		expect(getGeneration(db, id)?.error).toEqual({
			code: "invalid_settings",
			message:
				"Invalid generation settings: tools.search_project_documents: Unknown tool: search_project_documents",
			details: {
				issues: [
					{
						path: ["tools", "search_project_documents"],
						message: "Unknown tool: search_project_documents",
					},
				],
			},
		});
	});

	it("does not enable the document tools outside projects", async () => {
		addDocument("Notes", "text");
		const { id, assistantMessageId } = post(conversation(false), {
			patch: { tools: { echo: {} } },
		});
		const first = await llm.next();
		expect(first.request.tools?.map((tool) => tool.name)).toEqual(["echo"]);
		first.toolCall("call_1", "search_project_documents", { query: "text" });
		first.finish("tool-calls");
		const second = await llm.next();
		second.finish();
		await runner.wait(id);
		expect(
			getMessage(db, assistantMessageId)?.content.find(
				(part) => part.type === "tool-result",
			),
		).toMatchObject({
			isError: true,
			output: {
				error: "unknown_tool",
				message:
					"Unknown tool: search_project_documents. Available tools: echo",
			},
		});
	});
});
