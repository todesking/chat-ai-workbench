import type { Db } from "../db/database.ts";
import type { ProjectDocument } from "../db/schema.ts";
import { textRange } from "../text-range.ts";
import { getProjectDocumentText } from "./documents.ts";

export const DOCUMENT_READ_DEFAULT_MAX_CHARS = 100_000;

export type ProjectDocumentRead = {
	document: ProjectDocument;
	offset: number;
	// At most maxChars code points from offset; empty from the end on.
	text: string;
	// Where the rest starts when the text was cut (after the last line break
	// in the second half of the range, if any; see textRange), else null.
	nextOffset: number | null;
	// The length of the whole extracted text, in code points.
	totalChars: number;
};

// Reads a document's extracted text from the code point `offset`, the rule
// web_fetch's `offset` follows. Throws RepositoryError not_found, also for a
// document of another project.
export function readProjectDocument(
	db: Db,
	projectId: string,
	documentId: string,
	options: { offset?: number; maxChars?: number } = {},
): ProjectDocumentRead {
	const offset = options.offset ?? 0;
	const maxChars = options.maxChars ?? DOCUMENT_READ_DEFAULT_MAX_CHARS;
	if (!Number.isInteger(offset) || offset < 0) {
		throw new RangeError("offset must be a non-negative integer");
	}
	if (!Number.isInteger(maxChars) || maxChars < 1) {
		throw new RangeError("maxChars must be a positive integer");
	}
	const { document, text } = getProjectDocumentText(db, projectId, documentId);
	const range = textRange(text, offset, maxChars);
	return {
		document,
		offset,
		text: range.text,
		nextOffset: range.nextOffset,
		totalChars: document.textChars,
	};
}
