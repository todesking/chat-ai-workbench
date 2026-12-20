export type AttachmentErrorCode =
	| "unsupported_media_type"
	| "file_too_large"
	| "invalid_file";

// An uploaded attachment that cannot be taken as given.
export class AttachmentError extends Error {
	readonly code: AttachmentErrorCode;

	constructor(code: AttachmentErrorCode, message: string) {
		super(message);
		this.name = "AttachmentError";
		this.code = code;
	}
}
