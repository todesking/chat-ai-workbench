import * as z from "zod";
import { RepositoryError } from "../../db/errors.ts";
import { isTextMediaType } from "../../media-type.ts";
import type { ProjectDocumentReader } from "../../projects/reader.ts";
import type { JsonObject } from "../../shared/json-value.ts";
import {
	defineTool,
	type Tool,
	type ToolContext,
	type ToolResult,
} from "../types.ts";

export const SEARCH_PROJECT_DOCUMENTS_TOOL = "search_project_documents";
export const READ_PROJECT_DOCUMENT_TOOL = "read_project_document";
export const PROJECT_DOCUMENT_SEARCH_LIMIT = 10;
// The same as web_fetch's default maxChars.
export const PROJECT_DOCUMENT_READ_MAX_CHARS = 100_000;

const noOptions = z.strictObject({});

function errorResult(output: JsonObject): ToolResult {
	return { output, isError: true };
}

function readerOf(ctx: ToolContext): ProjectDocumentReader {
	if (ctx.projectDocuments === undefined) {
		throw new Error("No project documents are available");
	}
	return ctx.projectDocuments;
}

function isRepositoryError(error: unknown, code: string): boolean {
	return error instanceof RepositoryError && error.code === code;
}

export const searchProjectDocumentsTool = defineTool({
	name: SEARCH_PROJECT_DOCUMENTS_TOOL,
	description: `Search the documents of the current project for text containing every word of the query, and return up to ${PROJECT_DOCUMENT_SEARCH_LIMIT} hits, most relevant first. Each hit gives the document's ID and name, a snippet around the match and its offset in the document's text; to read on from there, call read_project_document with the document ID and that offset.`,
	inputSchema: z.strictObject({
		query: z
			.string()
			.describe(
				"Words to search for, separated by spaces; quote a phrase to search for it as a whole.",
			),
	}),
	optionsSchema: noOptions,
	async execute(input, _options, ctx) {
		const documents = readerOf(ctx);
		let hits: ReturnType<ProjectDocumentReader["search"]>;
		try {
			hits = documents.search(input.query, PROJECT_DOCUMENT_SEARCH_LIMIT);
		} catch (error) {
			if (!isRepositoryError(error, "invalid_query")) throw error;
			return errorResult({
				query: input.query,
				error: "invalid_input",
				message: error instanceof Error ? error.message : String(error),
			});
		}
		return {
			output: {
				query: input.query,
				results: hits.map((hit) => ({
					documentId: hit.documentId,
					name: hit.name,
					offset: hit.offset,
					snippet: hit.snippet,
				})),
			},
		};
	},
});

export const readProjectDocumentTool = defineTool({
	name: READ_PROJECT_DOCUMENT_TOOL,
	description: `Read the text of one of the current project's documents (the text extracted from PDFs), at most ${PROJECT_DOCUMENT_READ_MAX_CHARS} characters from the offset. Long text is truncated; the result then gives a nextOffset, and calling again with the same documentId and that offset returns the text that follows.`,
	inputSchema: z.strictObject({
		documentId: z.string().describe("The ID of the document."),
		offset: z
			.number()
			.int()
			.nonnegative()
			.default(0)
			.describe(
				"Where to start reading, in characters: an offset given by search_project_documents, or the nextOffset of a truncated result.",
			),
	}),
	optionsSchema: noOptions,
	async execute(input, _options, ctx) {
		const { documentId, offset } = input;
		const documents = readerOf(ctx);
		let read: ReturnType<ProjectDocumentReader["read"]>;
		try {
			read = documents.read(documentId, {
				offset,
				maxChars: PROJECT_DOCUMENT_READ_MAX_CHARS,
			});
		} catch (error) {
			if (!isRepositoryError(error, "not_found")) throw error;
			return errorResult({
				documentId,
				error: "not_found",
				message: `The project has no document ${documentId}`,
			});
		}
		const { document, totalChars, nextOffset } = read;
		if (offset > 0 && offset >= totalChars) {
			return errorResult({
				documentId,
				error: "invalid_offset",
				message: `Offset ${offset} is not before the end of the text, which has ${totalChars} characters`,
				totalChars,
			});
		}
		let bodyText = read.text;
		if (offset > 0) {
			bodyText = `[Continued from character ${offset} of ${totalChars}.]\n\n${bodyText}`;
		}
		if (nextOffset !== null) {
			bodyText = `${bodyText}\n\n[Truncated at character ${nextOffset} of ${totalChars}. To read the rest, call ${READ_PROJECT_DOCUMENT_TOOL} again with the same documentId and offset: ${nextOffset}.]`;
		}
		const mediaType = isTextMediaType(document.mediaType)
			? document.mediaType
			: "text/plain";
		const output: JsonObject = {
			documentId,
			name: document.name,
			offset,
			totalChars,
		};
		if (nextOffset !== null) output.nextOffset = nextOffset;
		return {
			output,
			body: {
				blobHash: await ctx.saveBlob(
					new TextEncoder().encode(bodyText),
					mediaType,
				),
				mediaType,
			},
		};
	},
});

// Enabled for replies in projects with documents, apart from the tools of the
// generation settings.
export const projectDocumentTools: readonly Tool[] = [
	searchProjectDocumentsTool,
	readProjectDocumentTool,
];
