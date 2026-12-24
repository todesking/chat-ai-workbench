import type { Db } from "../db/database.ts";
import { type ProjectDocumentRead, readProjectDocument } from "./read.ts";
import {
	type ProjectDocumentSearchHit,
	searchProjectDocuments,
} from "./search.ts";

// The documents of the project a generation runs in, bound to that project.
export type ProjectDocumentReader = {
	// Throws RepositoryError invalid_query when the query has no terms (or too
	// many).
	search(query: string, limit: number): ProjectDocumentSearchHit[];
	// Throws RepositoryError not_found for a document outside the project.
	read(
		documentId: string,
		options: { offset: number; maxChars: number },
	): ProjectDocumentRead;
};

// What the document tools may see of one project.
export function projectDocumentReader(
	db: Db,
	projectId: string,
): ProjectDocumentReader {
	return {
		search: (query, limit) =>
			searchProjectDocuments(db, projectId, query, limit),
		read: (documentId, options) =>
			readProjectDocument(db, projectId, documentId, options),
	};
}
