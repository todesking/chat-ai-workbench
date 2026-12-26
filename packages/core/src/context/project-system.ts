import type { ProjectContext, SystemSection } from "@caw/shared";
import {
	READ_PROJECT_DOCUMENT_TOOL,
	SEARCH_PROJECT_DOCUMENTS_TOOL,
} from "../tools/project-documents/project-documents.ts";
import { renderSystem } from "./render.ts";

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
// `system`, the project's name, its instructions and the list of its documents,
// those that are not blank.
export function projectSystemSections(
	system: string | undefined,
	context: ProjectContext | null,
): SystemSection[] {
	const sections: { source: SystemSection["source"]; text?: string }[] = [
		{ source: "settings", text: system },
		{
			source: "project_name",
			text:
				context === null
					? undefined
					: `<project_name>\n${context.name}\n</project_name>`,
		},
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
