import type { Db } from "../db/database.ts";
import type { ProjectDocumentReader } from "../tools/types.ts";
import { readProjectDocument } from "./read.ts";
import { searchProjectDocuments } from "./search.ts";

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
