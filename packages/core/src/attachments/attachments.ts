import { putBlob } from "../db/blobs.ts";
import type { Db } from "../db/database.ts";
import {
	isTextMediaType,
	PDF_MEDIA_TYPE,
	uploadMediaType,
} from "../projects/media-type.ts";
import {
	ATTACHMENT_IMAGE_MEDIA_TYPES,
	ATTACHMENT_MAX_BYTES,
	type UploadedBlob,
} from "../shared/content.ts";
import { AttachmentError } from "./errors.ts";

const BOM = [0xef, 0xbb, 0xbf];
const SUPPORTED = "images (PNG, JPEG, GIF, WebP), PDF and text are supported";

function isImageMediaType(mediaType: string): boolean {
	return (ATTACHMENT_IMAGE_MEDIA_TYPES as readonly string[]).includes(
		mediaType,
	);
}

function isSupported(mediaType: string): boolean {
	return (
		isImageMediaType(mediaType) ||
		mediaType === PDF_MEDIA_TYPE ||
		isTextMediaType(mediaType)
	);
}

// The media type of an attachment, by the rule of documentMediaType. Throws
// AttachmentError unsupported_media_type for other types.
export function attachmentMediaType(
	contentType: string | null | undefined,
	fileName: string,
): string {
	const result = uploadMediaType(contentType, fileName, isSupported);
	if (!("error" in result)) return result.mediaType;
	throw new AttachmentError(
		"unsupported_media_type",
		result.error === "unsupported"
			? `Unsupported attachment type: ${result.mediaType} (${SUPPORTED})`
			: `The type of ${JSON.stringify(fileName)} could not be determined (${SUPPORTED})`,
	);
}

function textBytes(bytes: Uint8Array): Uint8Array {
	const body = BOM.every((byte, i) => bytes[i] === byte)
		? bytes.subarray(BOM.length)
		: bytes;
	try {
		new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(body);
	} catch {
		throw new AttachmentError("invalid_file", "The text is not valid UTF-8");
	}
	return body;
}

export type UploadAttachmentInput = {
	// The file name, if any.
	filename: string | null;
	// The upload's Content-Type, if any.
	contentType?: string | null;
	bytes: Uint8Array;
	now?: number;
};

// Stores an attachment's bytes as a blob, kept for a while before a message
// refers to it (see UPLOADED_BLOB_GRACE_MS). Text is checked to be UTF-8
// (a leading BOM dropped) and stored with its charset.
export function uploadAttachment(
	db: Db,
	input: UploadAttachmentInput,
): UploadedBlob {
	const mediaType = attachmentMediaType(
		input.contentType,
		input.filename ?? "",
	);
	if (input.bytes.byteLength > ATTACHMENT_MAX_BYTES) {
		throw new AttachmentError(
			"file_too_large",
			`The file exceeds ${ATTACHMENT_MAX_BYTES} bytes`,
		);
	}
	const isText = isTextMediaType(mediaType);
	const data = isText ? textBytes(input.bytes) : input.bytes;
	const hash = putBlob(db, {
		data,
		mediaType: isText ? `${mediaType}; charset=utf-8` : mediaType,
		uploadedAt: input.now ?? Date.now(),
	});
	return { hash, mediaType, size: data.byteLength, filename: input.filename };
}
