import { citeMarker } from "@caw/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Db, openMemoryDatabase } from "../../db/database.ts";
import { createProject } from "../../db/projects.ts";
import {
	changeProjectDocumentType,
	createTextProjectDocument,
	uploadProjectDocument,
} from "../../projects/documents.ts";
import { projectDocumentReader } from "../../projects/reader.ts";
import { createToolRegistry } from "../registry.ts";
import { type TestToolContext, testToolContext } from "../test-helpers.ts";
import type { ToolResult } from "../types.ts";
import { pdfBytes } from "../web-fetch/fixtures.ts";
import {
	PROJECT_DOCUMENT_READ_MAX_CHARS,
	PROJECT_DOCUMENT_SEARCH_LIMIT,
	projectDocumentTools,
	READ_PROJECT_DOCUMENT_TOOL,
	SEARCH_PROJECT_DOCUMENTS_TOOL,
} from "./project-documents.ts";

const registry = createToolRegistry(projectDocumentTools);
const enabled = {
	[SEARCH_PROJECT_DOCUMENTS_TOOL]: {},
	[READ_PROJECT_DOCUMENT_TOOL]: {},
};

let db: Db;
let projectId: string;
let ctx: TestToolContext;

beforeEach(() => {
	db = openMemoryDatabase();
	projectId = createProject(db, { name: "Research" }).id;
	ctx = testToolContext({
		projectDocuments: projectDocumentReader(db, projectId),
	});
});

afterEach(() => {
	db.$client.close();
});

function addText(name: string, text: string, mediaType?: string) {
	return createTextProjectDocument(db, {
		projectId,
		name,
		text,
		...(mediaType === undefined ? {} : { mediaType }),
	});
}

function search(query: string) {
	return registry.execute(
		{ toolName: SEARCH_PROJECT_DOCUMENTS_TOOL, input: { query } },
		enabled,
		ctx,
	);
}

function read(input: Record<string, string | number>) {
	return registry.execute(
		{ toolName: READ_PROJECT_DOCUMENT_TOOL, input },
		enabled,
		ctx,
	);
}

// The body without the line of the citation marker, which it must start with.
function bodyText(result: ToolResult): string {
	const text = ctx.blobText(result.body?.blobHash ?? "");
	const markerLine = `Citation Marker: ${citeMarker(["turn0file0"])}\n\n`;
	if (!text.startsWith(markerLine)) throw new Error("No citation marker");
	return text.slice(markerLine.length);
}

describe("search_project_documents", () => {
	it("returns the hits of the project's documents", async () => {
		const memo = addText("Memo", "first line\nthe answer is 42");
		const other = createProject(db, { name: "Other" }).id;
		createTextProjectDocument(db, {
			projectId: other,
			name: "Elsewhere",
			text: "the answer is 7",
		});
		const result = await search("answer");
		expect(result).toEqual({
			output: {
				query: "answer",
				results: [
					{
						documentId: memo.id,
						name: "Memo",
						offset: 15,
						snippet: "first line\nthe answer is 42",
						citationMarker: citeMarker(["turn0file0"]),
					},
				],
			},
			sources: [
				{
					sourceId: "turn0file0",
					title: "Memo",
					snippet: "first line\nthe answer is 42",
				},
			],
		});
	});

	it("gives each hit a source of its own", async () => {
		addText("A", "common words");
		addText("B", "common words");
		const result = await search("common");
		expect(result.output).toMatchObject({
			results: [
				{ citationMarker: citeMarker(["turn0file0"]) },
				{ citationMarker: citeMarker(["turn0file1"]) },
			],
		});
		expect(result.sources?.map(({ sourceId }) => sourceId)).toEqual([
			"turn0file0",
			"turn0file1",
		]);
	});

	it("has no sources without hits", async () => {
		addText("Memo", "text");
		expect(await search("absent")).toEqual({
			output: { query: "absent", results: [] },
		});
	});

	it("returns at most the limit", async () => {
		for (let i = 0; i < PROJECT_DOCUMENT_SEARCH_LIMIT + 2; i++) {
			addText(`Doc ${i}`, "common words");
		}
		const result = await search("common");
		expect(result.output).toMatchObject({
			results: Array.from({ length: PROJECT_DOCUMENT_SEARCH_LIMIT }, () =>
				expect.anything(),
			),
		});
	});

	it("gives an invalid_input error for a query without terms", async () => {
		expect(await search("  ")).toEqual({
			output: {
				query: "  ",
				error: "invalid_input",
				message: expect.any(String),
			},
			isError: true,
		});
	});

	it("fails without the project's documents", async () => {
		const result = await registry.execute(
			{ toolName: SEARCH_PROJECT_DOCUMENTS_TOOL, input: { query: "x" } },
			enabled,
			testToolContext(),
		);
		expect(result).toMatchObject({
			isError: true,
			output: { error: "tool_failed" },
		});
	});
});

describe("read_project_document", () => {
	it("returns the text as a blob of the document's media type", async () => {
		const memo = addText("Memo", "# Title\nbody", "text/markdown");
		const result = await read({ documentId: memo.id });
		expect(result).toEqual({
			output: { documentId: memo.id, name: "Memo", offset: 0, totalChars: 12 },
			body: { blobHash: expect.any(String), mediaType: "text/markdown" },
			sources: [{ sourceId: "turn0file0", title: "Memo" }],
		});
		expect(bodyText(result)).toBe("# Title\nbody");
	});

	it("returns the text as the media type the document was changed to", async () => {
		const memo = addText("memo.txt", "# Title");
		expect((await read({ documentId: memo.id })).body?.mediaType).toBe(
			"text/plain",
		);
		changeProjectDocumentType(db, projectId, memo.id, "text/markdown");
		expect((await read({ documentId: memo.id })).body?.mediaType).toBe(
			"text/markdown",
		);
	});

	it("returns the text of a PDF as text/plain", async () => {
		const paper = await uploadProjectDocument(db, {
			projectId,
			name: "paper.pdf",
			bytes: pdfBytes({ pages: [["Page text"]] }),
		});
		const result = await read({ documentId: paper.id });
		expect(result.body?.mediaType).toBe("text/plain");
		expect(bodyText(result)).toBe("--- Page 1 ---\nPage text");
	});

	it("cuts long text and continues from nextOffset", async () => {
		const half = PROJECT_DOCUMENT_READ_MAX_CHARS / 2;
		const text = `${"a".repeat(half)}\n${"b".repeat(half)}\nrest`;
		const memo = addText("Long", text, "text/plain");
		const first = await read({ documentId: memo.id });
		expect(first.output).toEqual({
			documentId: memo.id,
			name: "Long",
			offset: 0,
			nextOffset: half + 1,
			totalChars: text.length,
		});
		expect(bodyText(first)).toBe(
			`${"a".repeat(half)}\n\n\n[Truncated at character ${half + 1} of ${text.length}. To read the rest, call read_project_document again with the same documentId and offset: ${half + 1}.]`,
		);
		const second = await read({ documentId: memo.id, offset: half + 1 });
		expect(second.output).toEqual({
			documentId: memo.id,
			name: "Long",
			offset: half + 1,
			totalChars: text.length,
		});
		expect(bodyText(second)).toBe(
			`[Continued from character ${half + 1} of ${text.length}.]\n\n${"b".repeat(half)}\nrest`,
		);
	});

	it("gives an invalid_offset error from the end of the text on", async () => {
		const memo = addText("Memo", "text");
		expect(await read({ documentId: memo.id, offset: 4 })).toEqual({
			output: {
				documentId: memo.id,
				error: "invalid_offset",
				message:
					"Offset 4 is not before the end of the text, which has 4 characters",
				totalChars: 4,
			},
			isError: true,
		});
	});

	it("reads an empty document from offset 0", async () => {
		const memo = addText("Empty", "");
		expect(await read({ documentId: memo.id })).toMatchObject({
			output: { offset: 0, totalChars: 0 },
		});
	});

	it("gives a not_found error for a document of another project", async () => {
		const other = createProject(db, { name: "Other" }).id;
		const elsewhere = createTextProjectDocument(db, {
			projectId: other,
			name: "Elsewhere",
			text: "secret",
		});
		expect(await read({ documentId: elsewhere.id })).toEqual({
			output: {
				documentId: elsewhere.id,
				error: "not_found",
				message: `The project has no document ${elsewhere.id}`,
			},
			isError: true,
		});
	});

	it("refuses a negative offset as invalid input", async () => {
		const memo = addText("Memo", "text");
		expect(await read({ documentId: memo.id, offset: -1 })).toMatchObject({
			isError: true,
			output: { error: "invalid_input" },
		});
	});
});
