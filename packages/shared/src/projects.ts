import * as z from "zod";
import { TimestampSchema } from "./schema-helpers.ts";

export const PROJECT_NAME_MAX_LENGTH = 200;
export const PROJECT_DOCUMENT_NAME_MAX_LENGTH = 255;

const ProjectNameSchema = z
	.string()
	.trim()
	.min(1)
	.max(PROJECT_NAME_MAX_LENGTH)
	.meta({ description: "Not empty (surrounding whitespace is removed)" });

const DocumentNameSchema = z
	.string()
	.trim()
	.min(1)
	.max(PROJECT_DOCUMENT_NAME_MAX_LENGTH)
	.meta({ description: "Not empty (surrounding whitespace is removed)" });

export const ProjectSchema = z
	.object({
		id: z.string(),
		name: z.string(),
		presetId: z.string().nullable().meta({
			description:
				"The preset of new chats in the project (null: the default preset)",
		}),
		instructions: z.string().nullable().meta({
			description:
				"Added to the system prompt of the project's reply generations",
		}),
		createdAt: TimestampSchema,
		updatedAt: TimestampSchema,
		deletedAt: TimestampSchema.nullable().meta({
			description:
				"When the project was moved to the trash (null: out of the trash)",
		}),
		lastActivityAt: TimestampSchema.meta({
			description:
				"The newest `updatedAt` of the project's conversations out of the trash, or `createdAt` when there is none",
		}),
		documentCount: z.number().int(),
		conversationCount: z.number().int().meta({
			description:
				"The project's conversations out of the trash or moved there with the project (for a project in the trash, those that restoring it brings back)",
		}),
	})
	.meta({ id: "Project" });

export const ProjectListStateSchema = z.enum(["active", "deleted"]);
export type ProjectListState = z.infer<typeof ProjectListStateSchema>;

export const ProjectListSchema = z
	.object({
		items: z.array(ProjectSchema).meta({
			description:
				"The projects out of the trash, newest `lastActivityAt` first, or those in it, newest `deletedAt` first (ties: id descending)",
		}),
	})
	.meta({ id: "ProjectList" });

export const CreateProjectBodySchema = z
	.strictObject({
		name: ProjectNameSchema,
		presetId: z.string().min(1).nullable().optional(),
		instructions: z.string().nullable().optional(),
	})
	.meta({ id: "CreateProjectBody" });

export const UpdateProjectBodySchema = z
	.strictObject({
		name: ProjectNameSchema.optional(),
		presetId: z.string().min(1).nullable().optional(),
		instructions: z.string().nullable().optional(),
	})
	.meta({ id: "UpdateProjectBody" });

export const ProjectDocumentSchema = z
	.object({
		id: z.string(),
		projectId: z.string(),
		name: z.string(),
		mediaType: z.string().meta({
			description: "The media type of the original file",
		}),
		fileHash: z.string().meta({
			description: "The blob of the original file",
		}),
		textHash: z.string().meta({
			description:
				"The blob of the extracted text (the same as `fileHash` for text documents)",
		}),
		chars: z.number().int().meta({
			description: "The length of the extracted text in code points",
		}),
		editable: z.boolean().meta({
			description: "Whether the document is text, whose text can be changed",
		}),
		createdAt: TimestampSchema,
		updatedAt: TimestampSchema,
	})
	.meta({ id: "ProjectDocument" });

export const ProjectDocumentListSchema = z
	.object({
		items: z.array(ProjectDocumentSchema).meta({
			description: "The project's documents by name",
		}),
	})
	.meta({ id: "ProjectDocumentList" });

export const ProjectDocumentDetailSchema = ProjectDocumentSchema.extend({
	text: z.string().meta({ description: "The extracted text" }),
}).meta({ id: "ProjectDocumentDetail" });

export const CreateProjectDocumentBodySchema = z
	.strictObject({
		name: DocumentNameSchema,
		text: z.string(),
		mediaType: z.string().min(1).optional().meta({
			description:
				"A text media type (default: `text/markdown` for a name ending in `.md`, in any case, and `text/plain` for others)",
		}),
	})
	.meta({ id: "CreateProjectDocumentBody" });

export const UploadProjectDocumentBodySchema = z
	.object({
		file: z.instanceof(File).meta({
			type: "string",
			format: "binary",
			description:
				"A text (`text/*`, `application/json`; UTF-8) or PDF file, at most 5 MB of text or 20 MB of PDF. Its name becomes the document's name. Its media type comes from its Content-Type, or from the file name's extension when that is empty or `application/octet-stream`.",
		}),
	})
	.meta({ id: "UploadProjectDocumentBody" });

export const UpdateProjectDocumentBodySchema = z
	.strictObject({
		name: DocumentNameSchema.optional(),
		text: z.string().optional().meta({
			description:
				"The new text, for text documents only (409 document_not_editable for others)",
		}),
		mediaType: z.string().min(1).optional().meta({
			description:
				"The new media type, a text one, for text documents only (409 document_not_editable for others)",
		}),
	})
	.meta({ id: "UpdateProjectDocumentBody" });

export const ProjectContextDocumentSchema = z.strictObject({
	id: z.string(),
	name: z.string(),
	mediaType: z.string(),
	chars: z.number().int().nonnegative(),
});

// What a reply generation in a project was given of it, stored as JSON in
// generations.project_context.
export const ProjectContextSchema = z
	.strictObject({
		projectId: z.string(),
		name: z.string(),
		instructions: z.string().nullable(),
		documents: z.array(ProjectContextDocumentSchema).meta({
			description: "The list of documents added to the system prompt",
		}),
		tools: z.array(z.string()).meta({
			description: "The names of the document tools that were enabled",
		}),
	})
	.meta({ id: "ProjectContext" });
export type ProjectContext = z.infer<typeof ProjectContextSchema>;
