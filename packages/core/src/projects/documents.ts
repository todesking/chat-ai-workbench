import { getBlob, putBlob } from "../db/blobs.ts";
import type { Db } from "../db/database.ts";
import {
	checkProjectEditable,
	createProjectDocument,
	getProjectDocument,
	replaceDocumentChunks,
	updateProjectDocument,
} from "../db/projects.ts";
import type { ProjectDocument } from "../db/schema.ts";
import { isTextMediaType, PDF_MEDIA_TYPE } from "../media-type.ts";
import { countCodePoints, splitText } from "../text-range.ts";
import { DocumentError } from "./errors.ts";
import { documentMediaType, textDocumentMediaType } from "./media-type.ts";

export const TEXT_DOCUMENT_MAX_BYTES = 5 * 1024 * 1024;
export const PDF_DOCUMENT_MAX_BYTES = 20 * 1024 * 1024;
// The length of the chunks the extracted text is searched in, in code points.
export const DOCUMENT_CHUNK_CHARS = 2000;

const DEFAULT_TEXT_MEDIA_TYPE = "text/markdown";
const BOM = [0xef, 0xbb, 0xbf];

const encoder = new TextEncoder();

function tooLarge(maxBytes: number): DocumentError {
	return new DocumentError(
		"document_too_large",
		`The document exceeds ${maxBytes} bytes`,
	);
}

function hasBom(bytes: Uint8Array): boolean {
	return BOM.every((byte, i) => bytes[i] === byte);
}

type DocumentContent = {
	file: { bytes: Uint8Array; mediaType: string };
	// Absent when the extracted text is the file itself.
	text?: { bytes: Uint8Array; mediaType: string };
	chars: number;
	chunks: { offset: number; body: string }[];
};

function content(
	file: DocumentContent["file"],
	text: string,
	textBlob?: DocumentContent["text"],
): DocumentContent {
	return {
		file,
		...(textBlob === undefined ? {} : { text: textBlob }),
		chars: countCodePoints(text),
		chunks: splitText(text, DOCUMENT_CHUNK_CHARS).map((piece) => ({
			offset: piece.offset,
			body: piece.text,
		})),
	};
}

function textBlobType(mediaType: string): string {
	return `${mediaType}; charset=utf-8`;
}

// A text document's file is its UTF-8 text without a leading BOM, so its
// extracted text is the file.
function textContent(bytes: Uint8Array, mediaType: string): DocumentContent {
	if (bytes.byteLength > TEXT_DOCUMENT_MAX_BYTES) {
		throw tooLarge(TEXT_DOCUMENT_MAX_BYTES);
	}
	const body = hasBom(bytes) ? bytes.subarray(BOM.length) : bytes;
	let text: string;
	try {
		text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
			body,
		);
	} catch {
		throw new DocumentError("invalid_document", "The text is not valid UTF-8");
	}
	return content({ bytes: body, mediaType: textBlobType(mediaType) }, text);
}

function textContentOf(text: string, mediaType: string): DocumentContent {
	return textContent(encoder.encode(text), mediaType);
}

async function pdfContent(
	bytes: Uint8Array,
	signal: AbortSignal,
): Promise<DocumentContent> {
	if (bytes.byteLength > PDF_DOCUMENT_MAX_BYTES) {
		throw tooLarge(PDF_DOCUMENT_MAX_BYTES);
	}
	const { extractPdf } = await import("../pdf.ts");
	const pdf = await extractPdf(bytes, signal);
	let text: string;
	if (!("error" in pdf)) text = pdf.text;
	else if (pdf.reason === "no_text") text = "";
	else throw new DocumentError("invalid_document", pdf.error);
	return content({ bytes, mediaType: PDF_MEDIA_TYPE }, text, {
		bytes: encoder.encode(text),
		mediaType: textBlobType("text/plain"),
	});
}

// Stores the blobs and returns the columns of the document row that hold
// them. Must run in the transaction that writes the row and its chunks.
function storeContent(db: Db, value: DocumentContent) {
	const fileHash = putBlob(db, {
		data: value.file.bytes,
		mediaType: value.file.mediaType,
	});
	const textHash =
		value.text === undefined
			? fileHash
			: putBlob(db, {
					data: value.text.bytes,
					mediaType: value.text.mediaType,
				});
	return { fileHash, textHash, textChars: value.chars };
}

function insertDocument(
	db: Db,
	input: { projectId: string; name: string; mediaType: string; now?: number },
	value: DocumentContent,
): ProjectDocument {
	return db.transaction(() => {
		const document = createProjectDocument(db, {
			...input,
			...storeContent(db, value),
		});
		replaceDocumentChunks(db, document.id, value.chunks);
		return document;
	});
}

export type UploadProjectDocumentInput = {
	projectId: string;
	// The file name, which also becomes the document's name.
	name: string;
	// The upload's Content-Type, if any.
	contentType?: string | null;
	bytes: Uint8Array;
	signal?: AbortSignal;
	// Read when the document is saved, after its text has been extracted.
	now?: () => number;
};

// Adds an uploaded text or PDF file to a project, with its extracted text
// and chunks. Throws DocumentError (unsupported_media_type,
// document_too_large, invalid_document) and RepositoryError not_found when
// the project does not exist, project_deleted when it is in the trash
// (checked before extracting the text, and again when saving).
export async function uploadProjectDocument(
	db: Db,
	input: UploadProjectDocumentInput,
): Promise<ProjectDocument> {
	checkProjectEditable(db, input.projectId);
	const mediaType = documentMediaType(input.contentType, input.name);
	const value =
		mediaType === PDF_MEDIA_TYPE
			? await pdfContent(
					input.bytes,
					input.signal ?? new AbortController().signal,
				)
			: textContent(input.bytes, mediaType);
	return insertDocument(
		db,
		{
			projectId: input.projectId,
			name: input.name,
			mediaType,
			...(input.now === undefined ? {} : { now: input.now() }),
		},
		value,
	);
}

export type CreateTextProjectDocumentInput = {
	projectId: string;
	name: string;
	text: string;
	// A text media type (default: text/markdown).
	mediaType?: string;
	now?: number;
};

// Adds a text document written as text. Throws DocumentError
// (unsupported_media_type, document_too_large) and RepositoryError not_found
// when the project does not exist, project_deleted when it is in the trash.
export function createTextProjectDocument(
	db: Db,
	input: CreateTextProjectDocumentInput,
): ProjectDocument {
	const mediaType = textDocumentMediaType(
		input.mediaType ?? DEFAULT_TEXT_MEDIA_TYPE,
	);
	return insertDocument(
		db,
		{
			projectId: input.projectId,
			name: input.name,
			mediaType,
			...(input.now === undefined ? {} : { now: input.now }),
		},
		textContentOf(input.text, mediaType),
	);
}

// Replaces the text of a text document, with its chunks; the old blob is no
// longer referenced by it. Throws DocumentError document_not_editable for a
// PDF, document_too_large, and RepositoryError not_found, project_deleted.
export function updateProjectDocumentText(
	db: Db,
	projectId: string,
	id: string,
	text: string,
	now?: number,
): ProjectDocument {
	return db.transaction(() => {
		checkProjectEditable(db, projectId);
		const document = getProjectDocument(db, projectId, id);
		if (!isTextMediaType(document.mediaType)) {
			throw new DocumentError(
				"document_not_editable",
				`The text of a ${document.mediaType} document cannot be changed`,
			);
		}
		const value = textContentOf(text, document.mediaType);
		const updated = updateProjectDocument(db, projectId, id, {
			...storeContent(db, value),
			...(now === undefined ? {} : { now }),
		});
		replaceDocumentChunks(db, id, value.chunks);
		return updated;
	});
}

// Throws RepositoryError not_found, project_deleted.
export function renameProjectDocument(
	db: Db,
	projectId: string,
	id: string,
	name: string,
	now?: number,
): ProjectDocument {
	return updateProjectDocument(db, projectId, id, {
		name,
		...(now === undefined ? {} : { now }),
	});
}

// The extracted text of a document. Throws RepositoryError not_found.
export function getProjectDocumentText(
	db: Db,
	projectId: string,
	id: string,
): { document: ProjectDocument; text: string } {
	const document = getProjectDocument(db, projectId, id);
	const blob = getBlob(db, document.textHash);
	if (blob === undefined) {
		throw new Error(`the text blob of document ${id} is missing`);
	}
	return {
		document,
		text: new TextDecoder("utf-8", { ignoreBOM: true }).decode(blob.data),
	};
}
