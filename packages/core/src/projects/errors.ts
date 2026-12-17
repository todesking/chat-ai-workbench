export type DocumentErrorCode =
	| "unsupported_media_type"
	| "document_too_large"
	| "invalid_document"
	| "document_not_editable";

// A project document that cannot be taken or changed as given.
export class DocumentError extends Error {
	readonly code: DocumentErrorCode;

	constructor(code: DocumentErrorCode, message: string) {
		super(message);
		this.name = "DocumentError";
		this.code = code;
	}
}
