import type { ProjectContext } from "@caw/shared";
import { getConversation } from "../db/conversations.ts";
import type { Db } from "../db/database.ts";
import { getProject, listProjectDocuments } from "../db/projects.ts";
import type { Generation } from "../db/schema.ts";
import {
	projectDocumentTools,
	READ_PROJECT_DOCUMENT_TOOL,
	SEARCH_PROJECT_DOCUMENTS_TOOL,
} from "../tools/project-documents/project-documents.ts";
import { createToolRegistry, type ToolRegistry } from "../tools/registry.ts";

// What a reply generation is given of its conversation's project, as the
// project is when it starts: null for title generations and conversations
// out of projects. The document tools are enabled when the project has
// documents.
export function resolveProjectContext(
	db: Db,
	generation: Generation,
): ProjectContext | null {
	if (generation.purpose !== "reply") return null;
	return db.transaction(() => {
		const projectId = getConversation(db, generation.conversationId)?.projectId;
		if (projectId === undefined || projectId === null) return null;
		const project = getProject(db, projectId);
		const documents = listProjectDocuments(db, projectId).map((document) => ({
			id: document.id,
			name: document.name,
			mediaType: document.mediaType,
			chars: document.textChars,
		}));
		const instructions = project.instructions?.trim()
			? project.instructions
			: null;
		return {
			projectId,
			name: project.name,
			instructions,
			documents,
			tools:
				documents.length === 0
					? []
					: [SEARCH_PROJECT_DOCUMENTS_TOOL, READ_PROJECT_DOCUMENT_TOOL],
		};
	});
}

// The registry of the generation settings' tools and the document tools,
// used by replies whose project context enables the latter. Throws when a tool
// has the name of a document tool, so no other tool may take one.
export function withProjectDocumentTools(tools: ToolRegistry): ToolRegistry {
	return createToolRegistry([...tools.list(), ...projectDocumentTools]);
}
