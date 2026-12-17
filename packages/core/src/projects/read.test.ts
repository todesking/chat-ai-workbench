import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Db, openMemoryDatabase } from "../db/database.ts";
import { createProject } from "../db/projects.ts";
import { pdfBytes } from "../tools/web-fetch/fixtures.ts";
import {
	createTextProjectDocument,
	uploadProjectDocument,
} from "./documents.ts";
import { readProjectDocument } from "./read.ts";

let db: Db;
let projectId: string;

beforeEach(() => {
	db = openMemoryDatabase();
	projectId = createProject(db, { name: "Research" }).id;
});

afterEach(() => {
	db.$client.close();
});

describe("readProjectDocument", () => {
	it("reads the whole text by default", () => {
		const document = createTextProjectDocument(db, {
			projectId,
			name: "Memo",
			text: "line one\nline two",
		});
		expect(readProjectDocument(db, projectId, document.id)).toEqual({
			document,
			offset: 0,
			text: "line one\nline two",
			nextOffset: null,
			totalChars: 17,
		});
	});

	it("cuts after the last line break in the second half and continues from nextOffset", () => {
		const text = "0123456\n89\nabcdefghijklmnop";
		const document = createTextProjectDocument(db, {
			projectId,
			name: "Memo",
			text,
		});
		const first = readProjectDocument(db, projectId, document.id, {
			maxChars: 16,
		});
		expect(first).toMatchObject({
			offset: 0,
			text: "0123456\n89\n",
			nextOffset: 11,
			totalChars: 27,
		});
		const second = readProjectDocument(db, projectId, document.id, {
			offset: 11,
			maxChars: 10,
		});
		expect(second).toMatchObject({
			offset: 11,
			text: "abcdefghij",
			nextOffset: 21,
		});
		const last = readProjectDocument(db, projectId, document.id, {
			offset: 21,
			maxChars: 10,
		});
		expect(last).toMatchObject({ text: "klmnop", nextOffset: null });
		expect(first.text + second.text + last.text).toBe(text);
	});

	it("reads nothing from the end of the text on", () => {
		const document = createTextProjectDocument(db, {
			projectId,
			name: "Memo",
			text: "😀text",
		});
		expect(
			readProjectDocument(db, projectId, document.id, { offset: 1 }),
		).toMatchObject({ text: "text", nextOffset: null, totalChars: 5 });
		expect(
			readProjectDocument(db, projectId, document.id, { offset: 5 }),
		).toMatchObject({ text: "", nextOffset: null, totalChars: 5 });
	});

	it("reads the extracted text of a PDF", async () => {
		const document = await uploadProjectDocument(db, {
			projectId,
			name: "paper.pdf",
			bytes: pdfBytes({ pages: [["Page text"]] }),
		});
		expect(readProjectDocument(db, projectId, document.id)).toMatchObject({
			text: "--- Page 1 ---\nPage text",
			nextOffset: null,
		});
	});

	it("throws not_found for a document of another project", () => {
		const other = createProject(db, { name: "Other" }).id;
		const document = createTextProjectDocument(db, {
			projectId: other,
			name: "Memo",
			text: "text",
		});
		expect(() => readProjectDocument(db, projectId, document.id)).toThrow(
			expect.objectContaining({ name: "RepositoryError", code: "not_found" }),
		);
	});

	it("refuses a negative offset", () => {
		const document = createTextProjectDocument(db, {
			projectId,
			name: "Memo",
			text: "text",
		});
		expect(() =>
			readProjectDocument(db, projectId, document.id, { offset: -1 }),
		).toThrow(RangeError);
	});
});
