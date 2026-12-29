import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { deleteUnreferencedBlobs, getBlob } from "../db/blobs.ts";
import { type Db, openMemoryDatabase } from "../db/database.ts";
import {
	createProject,
	listDocumentChunks,
	listProjectDocuments,
	requireProjectDocument,
	trashProject,
} from "../db/projects.ts";
import { pdfBytes } from "../tools/web-fetch/fixtures.ts";
import {
	changeProjectDocumentType,
	createTextProjectDocument,
	DOCUMENT_CHUNK_CHARS,
	getProjectDocumentText,
	PDF_DOCUMENT_MAX_BYTES,
	renameProjectDocument,
	TEXT_DOCUMENT_MAX_BYTES,
	updateProjectDocumentText,
	uploadProjectDocument,
} from "./documents.ts";

let db: Db;
let projectId: string;

beforeEach(() => {
	db = openMemoryDatabase();
	projectId = createProject(db, { name: "Research", now: 1 }).id;
});

afterEach(() => {
	db.$client.close();
});

const encoder = new TextEncoder();

function documentError(code: string) {
	return expect.objectContaining({ name: "DocumentError", code });
}

function blobCount(): number {
	return (
		db.$client
			.prepare<[], number>("SELECT count(*) FROM blobs")
			.pluck()
			.get() ?? 0
	);
}

function chunks(documentId: string) {
	return listDocumentChunks(db, documentId).map(({ offset, body }) => ({
		offset,
		body,
	}));
}

function upload(name: string, bytes: Uint8Array, contentType?: string) {
	return uploadProjectDocument(db, {
		projectId,
		name,
		bytes,
		...(contentType === undefined ? {} : { contentType }),
		now: () => 5,
	});
}

describe("uploadProjectDocument", () => {
	it("stores a text file as its own extracted text, with chunks", async () => {
		const document = await upload(
			"notes.md",
			encoder.encode("# Notes\nこんにちは"),
		);
		expect(document).toMatchObject({
			projectId,
			name: "notes.md",
			mediaType: "text/markdown",
			textChars: 13,
			createdAt: 5,
			updatedAt: 5,
		});
		expect(document.textHash).toBe(document.fileHash);
		const blob = getBlob(db, document.fileHash);
		expect(blob?.mediaType).toBe("text/markdown; charset=utf-8");
		expect(new TextDecoder().decode(blob?.data)).toBe("# Notes\nこんにちは");
		expect(chunks(document.id)).toEqual([
			{ offset: 0, body: "# Notes\nこんにちは" },
		]);
	});

	it("takes the Content-Type over the extension", async () => {
		const document = await upload(
			"data.txt",
			encoder.encode("{}"),
			"application/json; charset=utf-8",
		);
		expect(document.mediaType).toBe("application/json");
	});

	it("drops a leading BOM", async () => {
		const document = await upload(
			"bom.txt",
			new Uint8Array([0xef, 0xbb, 0xbf, ...encoder.encode("text")]),
		);
		expect(document.textChars).toBe(4);
		expect(getProjectDocumentText(db, projectId, document.id).text).toBe(
			"text",
		);
		expect([...(getBlob(db, document.fileHash)?.data ?? [])]).toEqual([
			...encoder.encode("text"),
		]);
		expect(chunks(document.id)).toEqual([{ offset: 0, body: "text" }]);
	});

	it("refuses text that is not valid UTF-8, storing nothing", async () => {
		await expect(
			upload("latin1.txt", new Uint8Array([0x63, 0x61, 0x66, 0xe9])),
		).rejects.toThrow(documentError("invalid_document"));
		expect(blobCount()).toBe(0);
		expect(listProjectDocuments(db, projectId)).toEqual([]);
	});

	it("refuses unsupported types", async () => {
		await expect(
			upload("picture.png", new Uint8Array([1, 2, 3])),
		).rejects.toThrow(documentError("unsupported_media_type"));
		await expect(
			upload("picture.txt", new Uint8Array([1]), "image/png"),
		).rejects.toThrow(documentError("unsupported_media_type"));
	});

	it("refuses text over 5 MB and PDFs over 20 MB", async () => {
		await expect(
			upload("ok.txt", new Uint8Array(TEXT_DOCUMENT_MAX_BYTES).fill(0x61)),
		).resolves.toMatchObject({ textChars: TEXT_DOCUMENT_MAX_BYTES });
		await expect(
			upload("big.txt", new Uint8Array(TEXT_DOCUMENT_MAX_BYTES + 1)),
		).rejects.toThrow(documentError("document_too_large"));
		await expect(
			upload("big.pdf", new Uint8Array(PDF_DOCUMENT_MAX_BYTES + 1)),
		).rejects.toThrow(documentError("document_too_large"));
	});

	it("extracts the text of a PDF into its own blob", async () => {
		const pdf = pdfBytes({
			pages: [["First page", "second line"], ["Second page"]],
		});
		const document = await upload("paper.pdf", pdf);
		const text =
			"--- Page 1 ---\nFirst page\nsecond line\n\n--- Page 2 ---\nSecond page";
		expect(document).toMatchObject({
			mediaType: "application/pdf",
			textChars: text.length,
		});
		expect(document.textHash).not.toBe(document.fileHash);
		const file = getBlob(db, document.fileHash);
		expect(file?.mediaType).toBe("application/pdf");
		expect([...(file?.data ?? [])]).toEqual([...pdf]);
		expect(getBlob(db, document.textHash)?.mediaType).toBe(
			"text/plain; charset=utf-8",
		);
		expect(getProjectDocumentText(db, projectId, document.id).text).toBe(text);
		expect(chunks(document.id)).toEqual([{ offset: 0, body: text }]);
	});

	it("extracts Japanese text from a PDF", async () => {
		const document = await upload(
			"日本語.pdf",
			pdfBytes({ font: "japanese", pages: [["日本語の資料です。"]] }),
		);
		expect(getProjectDocumentText(db, projectId, document.id).text).toBe(
			"--- Page 1 ---\n日本語の資料です。",
		);
	});

	it("takes a PDF without text as an empty text", async () => {
		const document = await upload(
			"scan.pdf",
			pdfBytes({ pages: [[], []] }),
			"application/pdf",
		);
		expect(document.textChars).toBe(0);
		expect(getProjectDocumentText(db, projectId, document.id).text).toBe("");
		expect(chunks(document.id)).toEqual([]);
	});

	it("refuses a PDF it cannot parse, storing nothing", async () => {
		await expect(
			upload("broken.pdf", encoder.encode("%PDF-1.7\nnot really a PDF")),
		).rejects.toThrow(documentError("invalid_document"));
		expect(blobCount()).toBe(0);
		expect(listProjectDocuments(db, projectId)).toEqual([]);
	});

	it("stores nothing when the project does not exist", async () => {
		await expect(
			uploadProjectDocument(db, {
				projectId: "missing",
				name: "notes.md",
				bytes: encoder.encode("text"),
			}),
		).rejects.toThrow(
			expect.objectContaining({ name: "RepositoryError", code: "not_found" }),
		);
		expect(blobCount()).toBe(0);
	});
});

describe("documents of a project in the trash", () => {
	const projectDeleted = expect.objectContaining({
		name: "RepositoryError",
		code: "project_deleted",
	});

	it("are not uploaded, refused before the PDF extraction", async () => {
		trashProject(db, projectId);
		// A PDF that cannot be parsed: extracting it would fail differently.
		await expect(
			upload("broken.pdf", encoder.encode("%PDF-1.7\nnot really a PDF")),
		).rejects.toThrow(projectDeleted);
		await expect(
			upload("notes.md", encoder.encode("text"), "text/markdown"),
		).rejects.toThrow(projectDeleted);
		expect(blobCount()).toBe(0);
		expect(listProjectDocuments(db, projectId)).toEqual([]);
	});

	it("are refused when the project goes to the trash during the extraction", async () => {
		const uploaded = upload("paper.pdf", pdfBytes({ pages: [["text"]] }));
		trashProject(db, projectId);
		await expect(uploaded).rejects.toThrow(projectDeleted);
		expect(blobCount()).toBe(0);
		expect(listProjectDocuments(db, projectId)).toEqual([]);
	});

	it("are neither created, changed nor renamed", async () => {
		const memo = createTextProjectDocument(db, {
			projectId,
			name: "Memo",
			text: "text",
		});
		const pdf = await upload("paper.pdf", pdfBytes({ pages: [["text"]] }));
		const blobs = blobCount();
		trashProject(db, projectId);

		expect(() =>
			createTextProjectDocument(db, { projectId, name: "New", text: "x" }),
		).toThrow(projectDeleted);
		expect(() =>
			updateProjectDocumentText(db, projectId, memo.id, "changed"),
		).toThrow(projectDeleted);
		expect(() =>
			updateProjectDocumentText(db, projectId, pdf.id, "changed"),
		).toThrow(projectDeleted);
		expect(() =>
			renameProjectDocument(db, projectId, memo.id, "Renamed"),
		).toThrow(projectDeleted);
		expect(() =>
			changeProjectDocumentType(db, projectId, memo.id, "text/markdown"),
		).toThrow(projectDeleted);

		expect(listProjectDocuments(db, projectId)).toEqual([memo, pdf]);
		expect(getProjectDocumentText(db, projectId, memo.id).text).toBe("text");
		expect(chunks(memo.id)).toEqual([{ offset: 0, body: "text" }]);
		expect(blobCount()).toBe(blobs);
	});
});

describe("chunks", () => {
	it("end after the last line break in the second half", () => {
		const first = `${"a".repeat(1500)}\n`;
		const text = `${first}${"b".repeat(1000)}`;
		const document = createTextProjectDocument(db, {
			projectId,
			name: "lines",
			text,
		});
		expect(chunks(document.id)).toEqual([
			{ offset: 0, body: first },
			{ offset: 1501, body: "b".repeat(1000) },
		]);
	});

	it("end at the limit when a line break is only in the first half", () => {
		const text = `${"a".repeat(500)}\n${"b".repeat(3000)}`;
		const document = createTextProjectDocument(db, {
			projectId,
			name: "long line",
			text,
		});
		const result = chunks(document.id);
		expect(result.map((chunk) => chunk.offset)).toEqual([
			0,
			DOCUMENT_CHUNK_CHARS,
		]);
		expect(result[0]?.body).toBe(text.slice(0, DOCUMENT_CHUNK_CHARS));
		expect(result.map((chunk) => chunk.body).join("")).toBe(text);
	});

	it("start at code point offsets", () => {
		const text = `${"😀".repeat(1500)}\n${"x".repeat(1000)}`;
		const document = createTextProjectDocument(db, {
			projectId,
			name: "emoji",
			text,
		});
		expect(chunks(document.id).map((chunk) => chunk.offset)).toEqual([0, 1501]);
	});
});

describe("createTextProjectDocument", () => {
	it.each([
		["a.md", "text/markdown"],
		["A.MD", "text/markdown"],
		["a.txt", "text/plain"],
		["Memo", "text/plain"],
		["md", "text/plain"],
		["a.md.txt", "text/plain"],
	])("creates %s as %s by default", (name, mediaType) => {
		const document = createTextProjectDocument(db, {
			projectId,
			name,
			text: "\uFEFFmemo",
		});
		expect(document).toMatchObject({ name, mediaType, textChars: 4 });
		expect(getBlob(db, document.fileHash)?.mediaType).toBe(
			`${mediaType}; charset=utf-8`,
		);
	});

	it("takes the given media type over the name", () => {
		const create = (name: string, mediaType: string) =>
			createTextProjectDocument(db, { projectId, name, text: "x", mediaType })
				.mediaType;
		expect(create("a.md", "text/plain")).toBe("text/plain");
		expect(create("a.txt", "Text/Markdown; charset=utf-8")).toBe(
			"text/markdown",
		);
	});

	it("refuses media types other than text, and text over 5 MB", () => {
		expect(() =>
			createTextProjectDocument(db, {
				projectId,
				name: "Memo",
				text: "x",
				mediaType: "application/pdf",
			}),
		).toThrow(documentError("unsupported_media_type"));
		expect(() =>
			createTextProjectDocument(db, {
				projectId,
				name: "Memo",
				text: "あ".repeat(TEXT_DOCUMENT_MAX_BYTES / 3 + 1),
			}),
		).toThrow(documentError("document_too_large"));
	});
});

describe("updateProjectDocumentText", () => {
	it("rebuilds the chunks and stops referring to the old blob", () => {
		const created = createTextProjectDocument(db, {
			projectId,
			name: "Memo",
			text: "old text",
			mediaType: "text/plain",
			now: 5,
		});
		const updated = updateProjectDocumentText(
			db,
			projectId,
			created.id,
			"new\ntext",
			9,
		);
		expect(updated).toMatchObject({
			mediaType: "text/plain",
			textChars: 8,
			updatedAt: 9,
		});
		expect(updated.textHash).toBe(updated.fileHash);
		expect(updated.fileHash).not.toBe(created.fileHash);
		expect(chunks(created.id)).toEqual([{ offset: 0, body: "new\ntext" }]);
		expect(deleteUnreferencedBlobs(db)).toBe(1);
		expect(getBlob(db, created.fileHash)).toBeUndefined();
		expect(getProjectDocumentText(db, projectId, created.id).text).toBe(
			"new\ntext",
		);
	});

	it("refuses to change the text of a PDF", async () => {
		const document = await upload("paper.pdf", pdfBytes({ pages: [["text"]] }));
		expect(() =>
			updateProjectDocumentText(db, projectId, document.id, "changed"),
		).toThrow(documentError("document_not_editable"));
		expect(requireProjectDocument(db, projectId, document.id)).toEqual(
			document,
		);
	});

	it("leaves the document alone when the text is too large", () => {
		const created = createTextProjectDocument(db, {
			projectId,
			name: "Memo",
			text: "text",
		});
		expect(() =>
			updateProjectDocumentText(
				db,
				projectId,
				created.id,
				"x".repeat(TEXT_DOCUMENT_MAX_BYTES + 1),
			),
		).toThrow(documentError("document_too_large"));
		expect(requireProjectDocument(db, projectId, created.id)).toEqual(created);
		expect(chunks(created.id)).toEqual([{ offset: 0, body: "text" }]);
	});

	it("throws not_found for a document of another project", () => {
		const other = createProject(db, { name: "Other" }).id;
		const created = createTextProjectDocument(db, {
			projectId: other,
			name: "Memo",
			text: "text",
		});
		expect(() =>
			updateProjectDocumentText(db, projectId, created.id, "x"),
		).toThrow(expect.objectContaining({ code: "not_found" }));
	});
});

describe("changeProjectDocumentType", () => {
	it("changes the type only, not even the blob's", () => {
		const created = createTextProjectDocument(db, {
			projectId,
			name: "a.txt",
			text: "some text",
			now: 5,
		});
		const before = chunks(created.id);
		expect(
			changeProjectDocumentType(
				db,
				projectId,
				created.id,
				"Text/Markdown; charset=utf-8",
				7,
			),
		).toEqual({ ...created, mediaType: "text/markdown", updatedAt: 7 });
		expect(getProjectDocumentText(db, projectId, created.id).text).toBe(
			"some text",
		);
		expect(chunks(created.id)).toEqual(before);
		expect(blobCount()).toBe(1);
	});

	it("refuses types other than text, and any for a PDF", async () => {
		const memo = createTextProjectDocument(db, {
			projectId,
			name: "Memo",
			text: "text",
		});
		const pdf = await upload("paper.pdf", pdfBytes({ pages: [["text"]] }));
		const change = (id: string, mediaType: string) => () =>
			changeProjectDocumentType(db, projectId, id, mediaType);
		for (const mediaType of ["application/pdf", "image/png", "markdown"]) {
			expect(change(memo.id, mediaType)).toThrow(
				documentError("unsupported_media_type"),
			);
		}
		for (const mediaType of ["text/plain", "application/pdf"]) {
			expect(change(pdf.id, mediaType)).toThrow(
				documentError("document_not_editable"),
			);
		}
		expect(listProjectDocuments(db, projectId)).toEqual([memo, pdf]);
	});

	it("throws not_found for a document of another project", () => {
		const other = createProject(db, { name: "Other" }).id;
		const created = createTextProjectDocument(db, {
			projectId: other,
			name: "Memo",
			text: "text",
		});
		expect(() =>
			changeProjectDocumentType(db, projectId, created.id, "text/markdown"),
		).toThrow(expect.objectContaining({ code: "not_found" }));
	});
});

describe("renameProjectDocument", () => {
	it("changes the name only, also to one of another type", () => {
		const created = createTextProjectDocument(db, {
			projectId,
			name: "Memo",
			text: "text",
			now: 5,
		});
		expect(
			renameProjectDocument(db, projectId, created.id, "Renamed.md", 7),
		).toEqual({ ...created, name: "Renamed.md", updatedAt: 7 });
	});
});
