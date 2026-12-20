import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getBlob } from "../db/blobs.ts";
import { type Db, openMemoryDatabase } from "../db/database.ts";
import { ATTACHMENT_MAX_BYTES } from "../shared/content.ts";
import { attachmentMediaType, uploadAttachment } from "./attachments.ts";

let db: Db;

beforeEach(() => {
	db = openMemoryDatabase();
});

afterEach(() => {
	db.$client.close();
});

const encoder = new TextEncoder();

describe("attachmentMediaType", () => {
	it.each([
		["image/PNG", "a.txt", "image/png"],
		["image/webp", "a", "image/webp"],
		["application/pdf", "a", "application/pdf"],
		["text/x-python; charset=utf-8", "a.py", "text/x-python"],
		[null, "photo.JPG", "image/jpeg"],
		["application/octet-stream", "anim.gif", "image/gif"],
		["", "notes.md", "text/markdown"],
	])("takes %j (file %j)", (contentType, name, expected) => {
		expect(attachmentMediaType(contentType, name)).toBe(expected);
	});

	it.each([
		["image/svg+xml", "a.svg"],
		["application/zip", "a.png"],
		[null, "archive.zip"],
		[null, ""],
	])("refuses %j (file %j)", (contentType, name) => {
		expect(() => attachmentMediaType(contentType, name)).toThrow(
			expect.objectContaining({
				name: "AttachmentError",
				code: "unsupported_media_type",
			}),
		);
	});
});

describe("uploadAttachment", () => {
	it("stores the bytes with the time of the upload", () => {
		const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
		const uploaded = uploadAttachment(db, {
			filename: "a.png",
			contentType: "image/png",
			bytes,
			now: 123,
		});
		expect(uploaded).toEqual({
			hash: expect.stringMatching(/^[0-9a-f]{64}$/),
			mediaType: "image/png",
			size: 4,
			filename: "a.png",
		});
		const blob = getBlob(db, uploaded.hash);
		expect(blob?.mediaType).toBe("image/png");
		expect(blob?.uploadedAt).toBe(123);
		expect(new Uint8Array(blob?.data ?? [])).toEqual(bytes);
	});

	it("stores text without its BOM, with its charset", () => {
		const uploaded = uploadAttachment(db, {
			filename: "a.md",
			contentType: null,
			bytes: new Uint8Array([0xef, 0xbb, 0xbf, ...encoder.encode("# Hi")]),
		});
		expect(uploaded.mediaType).toBe("text/markdown");
		expect(uploaded.size).toBe(4);
		const blob = getBlob(db, uploaded.hash);
		expect(blob?.mediaType).toBe("text/markdown; charset=utf-8");
		expect(blob?.data.toString("utf-8")).toBe("# Hi");
	});

	it("refuses text that is not UTF-8", () => {
		expect(() =>
			uploadAttachment(db, {
				filename: "a.txt",
				contentType: "text/plain",
				bytes: new Uint8Array([0xff, 0xfe, 0x41]),
			}),
		).toThrow(expect.objectContaining({ code: "invalid_file" }));
	});

	it("refuses a file larger than the limit", () => {
		expect(() =>
			uploadAttachment(db, {
				filename: "a.pdf",
				contentType: "application/pdf",
				bytes: new Uint8Array(ATTACHMENT_MAX_BYTES + 1),
			}),
		).toThrow(expect.objectContaining({ code: "file_too_large" }));
	});
});
