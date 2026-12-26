import { getBlob } from "@caw/core";
import {
	createConversation,
	putBlob,
	UPLOADED_BLOB_GRACE_MS,
} from "@caw/core/testing";
import { PostMessagesResultSchema, UploadedBlobSchema } from "@caw/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	createTestContext,
	expectError,
	expectJson,
	type TestContext,
} from "../test-helpers.ts";
import { BLOB_UPLOAD_MAX_BYTES } from "./blobs.ts";

let t: TestContext;

beforeEach(() => {
	t = createTestContext({ answerTitles: false });
});

afterEach(async () => {
	vi.useRealTimers();
	await t.close();
});

function upload(file: Blob | string, name = "file") {
	const form = new FormData();
	if (typeof file === "string") form.append("file", file);
	else form.append("file", file, name);
	return t.request("/api/blobs", { method: "POST", body: form });
}

function uploadOk(file: Blob, name: string) {
	return expectJson(upload(file, name), 201, UploadedBlobSchema);
}

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

describe("POST /api/blobs", () => {
	it.each([
		["image/png", "a.png", "image/png"],
		["image/jpeg", "a.jpg", "image/jpeg"],
		["image/gif", "a.gif", "image/gif"],
		["image/webp", "a.webp", "image/webp"],
		["application/pdf", "a.pdf", "application/pdf"],
		["", "a.png", "image/png"],
		["application/octet-stream", "a.pdf", "application/pdf"],
	])("takes %j (file %j)", async (type, name, mediaType) => {
		const uploaded = await uploadOk(new Blob([PNG], { type }), name);
		expect(uploaded).toEqual({
			hash: expect.stringMatching(/^[0-9a-f]{64}$/),
			mediaType,
			size: PNG.byteLength,
			filename: name,
		});
		const res = await t.request(`/api/blobs/${uploaded.hash}`);
		expect(res.headers.get("content-type")).toBe(mediaType);
		expect(new Uint8Array(await res.arrayBuffer())).toEqual(PNG);
	});

	it.each([
		["text/plain", "a.txt", "text/plain"],
		["text/markdown", "a.md", "text/markdown"],
		["application/json", "a.json", "application/json"],
		["", "a.md", "text/markdown"],
	])("takes text %j (file %j)", async (type, name, mediaType) => {
		const uploaded = await uploadOk(new Blob(["# Hello"], { type }), name);
		expect(uploaded).toMatchObject({ mediaType, size: 7, filename: name });
		const res = await t.request(`/api/blobs/${uploaded.hash}`);
		expect(res.headers.get("content-type")).toBe(`${mediaType}; charset=utf-8`);
		expect(await res.text()).toBe("# Hello");
	});

	it("gives the same hash for the same bytes", async () => {
		const first = await uploadOk(new Blob([PNG], { type: "image/png" }), "a");
		const second = await uploadOk(
			new Blob([PNG], { type: "image/png" }),
			"b.png",
		);
		expect(second.hash).toBe(first.hash);
		expect(second.filename).toBe("b.png");
	});

	it("refuses other formats with 415", async () => {
		await expectError(
			upload(new Blob(["<svg/>"], { type: "image/svg+xml" }), "a.svg"),
			415,
			"unsupported_media_type",
		);
		await expectError(
			upload(new Blob(["data"]), "archive.zip"),
			415,
			"unsupported_media_type",
		);
	});

	it("refuses text that is not UTF-8 with 400", async () => {
		await expectError(
			upload(
				new Blob([new Uint8Array([0xff, 0xfe, 0x41])], { type: "text/plain" }),
				"bad.txt",
			),
			400,
			"invalid_file",
		);
	});

	it("refuses files over 20 MB with 413", async () => {
		const big = await expectError(
			upload(
				new Blob([new Uint8Array(20 * 1024 * 1024 + 1)], {
					type: "application/pdf",
				}),
				"big.pdf",
			),
			413,
			"file_too_large",
		);
		expect(big.message).toMatch(/^The file exceeds/);
		// Refused while reading the request, before the form is parsed.
		const streamed = await expectError(
			upload(
				new Blob([new Uint8Array(BLOB_UPLOAD_MAX_BYTES + 1)], {
					type: "application/pdf",
				}),
				"huge.pdf",
			),
			413,
			"file_too_large",
		);
		expect(streamed.message).toMatch(/^The request exceeds/);
	});

	it("refuses requests without a file", async () => {
		await expectError(
			t.request("/api/blobs", { method: "POST", body: new FormData() }),
			400,
			"bad_request",
		);
		await expectError(upload("just text"), 400, "bad_request");
		await expectError(
			t.json("POST", "/api/blobs", { file: "x" }),
			415,
			"unsupported_media_type",
		);
	});

	it("keeps an unsent upload from the unused blob deletion until the grace period ends", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		const start = new Date("2026-01-01T00:00:00Z").getTime();
		vi.setSystemTime(start);
		// The runner reads the clock it was created with.
		await t.close();
		t = createTestContext({ answerTitles: false });
		const unsent = await uploadOk(new Blob([PNG], { type: "image/png" }), "a");
		const sent = await uploadOk(
			new Blob(["notes"], { type: "text/plain" }),
			"notes.txt",
		);
		const { id } = createConversation(t.db);
		await expectJson(
			t.json("POST", `/api/conversations/${id}/messages`, {
				parentId: null,
				message: {
					role: "user",
					content: [
						{ type: "file", blobHash: sent.hash, mediaType: sent.mediaType },
					],
				},
			}),
			201,
			PostMessagesResultSchema,
		);

		await t.runner.deleteUnusedBlobs();
		expect(getBlob(t.db, unsent.hash)).toBeDefined();

		vi.setSystemTime(start + UPLOADED_BLOB_GRACE_MS - 1);
		await t.runner.deleteUnusedBlobs();
		expect(getBlob(t.db, unsent.hash)).toBeDefined();

		vi.setSystemTime(start + UPLOADED_BLOB_GRACE_MS);
		await t.runner.deleteUnusedBlobs();
		expect(getBlob(t.db, unsent.hash)).toBeUndefined();
		expect(getBlob(t.db, sent.hash)).toBeDefined();
	});
});

describe("GET /api/blobs/{hash}", () => {
	async function get(mediaType: string) {
		const hash = putBlob(t.db, { data: PNG, mediaType });
		const res = await t.request(`/api/blobs/${hash}`);
		expect(res.status).toBe(200);
		expect(res.headers.get("x-content-type-options")).toBe("nosniff");
		return res;
	}

	it.each([
		"application/pdf",
		"Application/PDF; charset=binary",
		"application/pdf; a=b, text/html",
		"application/pdf;, text/html",
	])("does not sandbox %j, sent as application/pdf", async (mediaType) => {
		const res = await get(mediaType);
		expect(res.headers.get("content-security-policy")).toBeNull();
		expect(res.headers.get("content-type")).toBe("application/pdf");
	});

	it.each([
		"text/html; charset=utf-8",
		"image/png",
		"text/plain; charset=utf-8",
		"application/pdf, text/html",
		"text/html; type=application/pdf",
	])("sandboxes %j", async (mediaType) => {
		const res = await get(mediaType);
		expect(res.headers.get("content-security-policy")).toBe("sandbox");
		expect(res.headers.get("content-type")).toBe(mediaType);
	});
});
