import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Db, openMemoryDatabase } from "../db/database.ts";
import { createProject } from "../db/projects.ts";
import {
	createTextProjectDocument,
	DOCUMENT_CHUNK_CHARS,
} from "./documents.ts";
import { searchProjectDocuments } from "./search.ts";

let db: Db;
let projectId: string;

beforeEach(() => {
	db = openMemoryDatabase();
	projectId = createProject(db, { name: "Research" }).id;
});

afterEach(() => {
	db.$client.close();
});

function addDocument(name: string, text: string, project = projectId) {
	return createTextProjectDocument(db, { projectId: project, name, text });
}

function search(query: string, limit = 10) {
	return searchProjectDocuments(db, projectId, query, limit);
}

// A line of filler text that none of the queries match.
function filler(length: number): string {
	return `${"-".repeat(length - 1)}\n`;
}

describe("searchProjectDocuments", () => {
	it("needs every term in the same chunk", () => {
		// Two chunks: "alpha" in the first, "omega" in the second.
		const split = addDocument(
			"split",
			`alpha ${filler(DOCUMENT_CHUNK_CHARS - 6)}omega`,
		);
		const together = addDocument("together", "alpha and omega");
		expect(search("alpha omega")).toEqual([
			{
				documentId: together.id,
				name: "together",
				offset: 0,
				snippet: "alpha and omega",
			},
		]);
		expect(search("omega").map((hit) => [hit.documentId, hit.offset])).toEqual(
			expect.arrayContaining([
				[split.id, DOCUMENT_CHUNK_CHARS],
				[together.id, 10],
			]),
		);
	});

	it("ranks by bm25", () => {
		const once = addDocument("once", "searching once with other words here");
		const often = addDocument("often", "searching searching searching");
		expect(search("searching").map((hit) => hit.documentId)).toEqual([
			often.id,
			once.id,
		]);
	});

	it("finds terms of two characters, ordered by document and offset", () => {
		const b = addDocument("b", "東京と大阪");
		const a = addDocument(
			"a",
			`${filler(DOCUMENT_CHUNK_CHARS)}大阪の話\n${filler(DOCUMENT_CHUNK_CHARS)}また大阪`,
		);
		expect(search("大阪").map((hit) => [hit.name, hit.offset])).toEqual([
			["a", DOCUMENT_CHUNK_CHARS],
			["a", DOCUMENT_CHUNK_CHARS * 2 + 5 + 2],
			["b", 3],
		]);
		expect(search("大阪 東京").map((hit) => hit.documentId)).toEqual([b.id]);
		expect(search("大阪 話").map((hit) => hit.documentId)).toEqual([a.id]);
	});

	it("combines long and short terms", () => {
		addDocument("one", "検索の仕組み");
		const two = addDocument("two", "検索の仕組みと索引");
		expect(search("検索の仕組み 索引").map((hit) => hit.documentId)).toEqual([
			two.id,
		]);
	});

	it("leaves out the documents of other projects", () => {
		const other = createProject(db, { name: "Other" }).id;
		addDocument("theirs", "shared keyword", other);
		const mine = addDocument("mine", "shared keyword");
		expect(search("keyword").map((hit) => hit.documentId)).toEqual([mine.id]);
		expect(search("ke").map((hit) => hit.documentId)).toEqual([mine.id]);
	});

	it("gives a snippet around the first occurrence and its offset", () => {
		const before = "a".repeat(500);
		const after = "b".repeat(500);
		const document = addDocument("long", `${before}Needle${after}`);
		const [hit] = search("needle");
		expect(hit?.documentId).toBe(document.id);
		expect(hit?.offset).toBe(500);
		expect(hit?.snippet).toBe(`…${"a".repeat(100)}Needle${"b".repeat(194)}…`);
	});

	it("takes the earliest occurrence of any term", () => {
		addDocument("doc", `${"x".repeat(50)}second ${"y".repeat(10)} first`);
		expect(search("first second")[0]?.offset).toBe(50);
	});

	it("counts the offset in code points", () => {
		addDocument("emoji", "😀😀 needle");
		expect(search("needle")[0]).toMatchObject({
			offset: 3,
			snippet: "😀😀 needle",
		});
	});

	it("returns at most limit hits", () => {
		for (const name of ["a", "b", "c"]) addDocument(name, "common");
		expect(search("common", 2)).toHaveLength(2);
		expect(search("co", 2).map((hit) => hit.name)).toEqual(["a", "b"]);
	});

	it("throws invalid_query without terms", () => {
		expect(() => search("  ")).toThrow(
			expect.objectContaining({
				name: "RepositoryError",
				code: "invalid_query",
			}),
		);
	});

	it("treats FTS5 syntax in terms as text", () => {
		const document = addDocument("syntax", 'say "AND" or NEAR(x) * 100%');
		expect(search('"\\"AND\\""').map((hit) => hit.documentId)).toEqual([]);
		expect(search("NEAR(x) 100%").map((hit) => hit.documentId)).toEqual([
			document.id,
		]);
		expect(search("_").map((hit) => hit.documentId)).toEqual([]);
	});
});
