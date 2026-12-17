import { type SQL, sql } from "drizzle-orm";
import type { Db } from "../db/database.ts";
import {
	ftsPhrase,
	likeContains,
	parseSearchQuery,
	usesTrigramIndex,
} from "../db/search.ts";

export type ProjectDocumentSearchHit = {
	documentId: string;
	name: string;
	// Where the first occurrence of a term in the chunk starts in the
	// document's extracted text, in code points.
	offset: number;
	// About SNIPPET_CHARS code points of the chunk around that occurrence,
	// with an ellipsis where it was cut.
	snippet: string;
};

const SNIPPET_CHARS = 300;
const SNIPPET_CONTEXT = 100;
const ELLIPSIS = "…";

function escapeRegExp(text: string): string {
	return text.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
}

// The code point index of the first occurrence of any of the terms, ignoring
// case like the search does (0 when none is found, as LIKE folds only ASCII
// letters and FTS5 more).
function firstOccurrence(text: string, terms: string[]): number {
	let first: number | undefined;
	for (const term of terms) {
		const match = new RegExp(escapeRegExp(term), "iu").exec(text);
		if (match !== null && (first === undefined || match.index < first)) {
			first = match.index;
		}
	}
	return first === undefined ? 0 : [...text.slice(0, first)].length;
}

function hit(row: ChunkRow, terms: string[]): ProjectDocumentSearchHit {
	const chars = [...row.body];
	const at = firstOccurrence(row.body, terms);
	let start = Math.max(0, at - SNIPPET_CONTEXT);
	const end = Math.min(chars.length, start + SNIPPET_CHARS);
	start = Math.max(0, end - SNIPPET_CHARS);
	const snippet = `${start > 0 ? ELLIPSIS : ""}${chars.slice(start, end).join("")}${end < chars.length ? ELLIPSIS : ""}`;
	return {
		documentId: row.document_id,
		name: row.name,
		offset: row.offset + at,
		snippet,
	};
}

type ChunkRow = {
	document_id: string;
	name: string;
	offset: number;
	body: string;
};

// The chunks of the project's documents that contain every term of the query
// (split by splitSearchQuery; terms of three or more code points through
// project_document_fts, shorter ones through LIKE), at most `limit`. Ordered
// by bm25 when a term is long enough for the index, otherwise by document
// (name, id) and offset. Throws RepositoryError invalid_query when the query
// has no terms (or too many).
export function searchProjectDocuments(
	db: Db,
	projectId: string,
	query: string,
	limit: number,
): ProjectDocumentSearchHit[] {
	if (!Number.isInteger(limit) || limit < 1) {
		throw new RangeError("limit must be a positive integer");
	}
	const terms = parseSearchQuery(query);
	const indexed = terms.filter(usesTrigramIndex);
	const scanned: SQL[] = terms
		.filter((term) => !usesTrigramIndex(term))
		.map((term) => likeContains(sql`c.body`, term));
	const inProject = sql`d.project_id = ${projectId}`;
	const columns = sql`c.document_id, d.name, c."offset", c.body`;
	const rows =
		indexed.length === 0
			? db.all<ChunkRow>(sql`
				select ${columns}
				from project_document_chunks c
				join project_documents d on d.id = c.document_id
				where ${sql.join([inProject, ...scanned], sql` and `)}
				order by d.name, d.id, c."offset"
				limit ${limit}
			`)
			: db.all<ChunkRow>(sql`
				select ${columns}
				from project_document_fts f
				join project_document_chunks c on c.id = f.rowid
				join project_documents d on d.id = c.document_id
				where ${sql.join(
					[
						sql`project_document_fts match ${indexed.map(ftsPhrase).join(" AND ")}`,
						inProject,
						...scanned,
					],
					sql` and `,
				)}
				order by bm25(project_document_fts), c.id
				limit ${limit}
			`);
	return rows.map((row) => hit(row, terms));
}
