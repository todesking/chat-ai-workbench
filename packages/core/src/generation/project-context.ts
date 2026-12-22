import { renderSystem } from "../context/render.ts";
import { getConversation } from "../db/conversations.ts";
import type { Db } from "../db/database.ts";
import { getProject, listProjectDocuments } from "../db/projects.ts";
import type { Generation } from "../db/schema.ts";
import type { SystemSection } from "../shared/context.ts";
import type { ProjectContext } from "../shared/projects.ts";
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

function documentCatalog(context: ProjectContext): string | undefined {
	if (context.documents.length === 0) return undefined;
	const lines = context.documents.map(
		(document) =>
			`- ${document.id}: ${document.name} (${document.mediaType}, ${document.chars} chars)`,
	);
	return [
		"<project_documents>",
		`The project has these documents. Search them with ${SEARCH_PROJECT_DOCUMENTS_TOOL} and read them with ${READ_PROJECT_DOCUMENT_TOOL}.`,
		...lines,
		"</project_documents>",
	].join("\n");
}

// The sections of the system prompt sent to the model: the settings'
// `system`, the project's instructions and the list of its documents, those
// that are not blank.
export function projectSystemSections(
	system: string | undefined,
	context: ProjectContext | null,
): SystemSection[] {
	const sections: { source: SystemSection["source"]; text?: string }[] = [
		{ source: "settings", text: system },
		{
			source: "project_instructions",
			text:
				context?.instructions === null || context?.instructions === undefined
					? undefined
					: `<project_instructions>\n${context.instructions}\n</project_instructions>`,
		},
		{
			source: "project_documents",
			text: context === null ? undefined : documentCatalog(context),
		},
	];
	return sections.flatMap(({ source, text }) =>
		text === undefined || text.trim() === "" ? [] : [{ source, text }],
	);
}

// The system prompt sent to the model: the sections of
// `projectSystemSections` joined by blank lines.
export function projectSystemPrompt(
	system: string | undefined,
	context: ProjectContext | null,
): string | undefined {
	return renderSystem(projectSystemSections(system, context));
}

// The registry of the generation settings' tools and the document tools,
// used by replies whose project context enables the latter.
export function withProjectDocumentTools(tools: ToolRegistry): ToolRegistry {
	return createToolRegistry([...tools.list(), ...projectDocumentTools]);
}
