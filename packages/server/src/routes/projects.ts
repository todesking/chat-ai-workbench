import {
	createProject,
	createTextProjectDocument,
	deleteProjectDocument,
	getProject,
	getProjectDocument,
	getProjectDocumentText,
	isTextMediaType,
	listProjectDocuments,
	listProjects,
	PDF_DOCUMENT_MAX_BYTES,
	type ProjectDocument,
	type ProjectWithActivity,
	renameProjectDocument,
	restoreProject,
	trashProject,
	updateProject,
	updateProjectDocumentText,
	uploadProjectDocument,
} from "@caw/core";
import {
	CreateProjectBodySchema,
	CreateProjectDocumentBodySchema,
	PROJECT_DOCUMENT_NAME_MAX_LENGTH,
	ProjectDocumentDetailSchema,
	ProjectDocumentListSchema,
	ProjectDocumentSchema,
	ProjectListSchema,
	ProjectListStateSchema,
	ProjectSchema,
	UpdateProjectBodySchema,
	UpdateProjectDocumentBodySchema,
	UploadProjectDocumentBodySchema,
} from "@caw/shared";
import { createRoute, z } from "@hono/zod-openapi";
import { bodyLimit } from "hono/body-limit";
import { ApiError, errorResponse, validationError } from "../errors.ts";
import { IdParamSchema, ProjectDocumentParamSchema } from "../params.ts";
import {
	type AppDeps,
	BODY_ERRORS,
	createRouter,
	errorResponses,
} from "../router.ts";

const tags = ["projects"];

// Room for the multipart framing around the largest file accepted.
export const UPLOAD_MAX_BYTES = PDF_DOCUMENT_MAX_BYTES + 1024 * 1024;

const listRoute = createRoute({
	method: "get",
	path: "/projects",
	tags,
	summary: "List the projects out of the trash or in it",
	description:
		"Not paged. `state` chooses the projects out of the trash (`active`, ordered by `lastActivityAt` descending) or those in it (`deleted`, ordered by `deletedAt` descending); ties are ordered by id descending.",
	request: {
		query: z.object({ state: ProjectListStateSchema.default("active") }),
	},
	responses: {
		200: {
			description: "The projects",
			content: { "application/json": { schema: ProjectListSchema } },
		},
		...errorResponses(),
	},
});

const createProjectRoute = createRoute({
	method: "post",
	path: "/projects",
	tags,
	summary: "Create a project",
	description:
		"The preset is not checked: one that does not exist fails the generations that would use it (409 settings_not_configured).",
	request: {
		body: {
			content: { "application/json": { schema: CreateProjectBodySchema } },
			required: true,
		},
	},
	responses: {
		201: {
			description: "The created project",
			content: { "application/json": { schema: ProjectSchema } },
		},
		...errorResponses(BODY_ERRORS),
	},
});

const getRoute = createRoute({
	method: "get",
	path: "/projects/{id}",
	tags,
	summary: "Get a project (also one in the trash)",
	request: { params: IdParamSchema },
	responses: {
		200: {
			description: "The project",
			content: { "application/json": { schema: ProjectSchema } },
		},
		...errorResponses({ 404: ["not_found"] }),
	},
});

const updateRoute = createRoute({
	method: "patch",
	path: "/projects/{id}",
	tags,
	summary: "Change a project's name, preset or instructions",
	description:
		"`presetId` and `instructions` are unset with null; the name cannot be. The preset is not checked. Fails with 409 project_deleted for a project in the trash.",
	request: {
		params: IdParamSchema,
		body: {
			content: { "application/json": { schema: UpdateProjectBodySchema } },
			required: true,
		},
	},
	responses: {
		200: {
			description: "The updated project",
			content: { "application/json": { schema: ProjectSchema } },
		},
		...errorResponses(BODY_ERRORS, {
			404: ["not_found"],
			409: ["project_deleted"],
		}),
	},
});

const deleteRoute = createRoute({
	method: "delete",
	path: "/projects/{id}",
	tags,
	summary: "Move a project to the trash",
	description:
		"The project keeps its documents, and its conversations out of the trash go there with it, staying in the project; their running generations go on. Restoring the project brings them back. Does nothing for a project already in the trash.",
	request: { params: IdParamSchema },
	responses: {
		204: { description: "Moved to the trash" },
		...errorResponses({ 404: ["not_found"] }),
	},
});

const restoreRoute = createRoute({
	method: "post",
	path: "/projects/{id}/restore",
	tags,
	summary: "Restore a project from the trash",
	description:
		"Brings back the conversations that went to the trash with the project; those moved there on their own stay in the trash. Does nothing for a project out of the trash.",
	request: { params: IdParamSchema },
	responses: {
		200: {
			description: "The restored project",
			content: { "application/json": { schema: ProjectSchema } },
		},
		...errorResponses({ 404: ["not_found"] }),
	},
});

const purgeRoute = createRoute({
	method: "post",
	path: "/projects/{id}/purge",
	tags,
	summary: "Delete a project in the trash for good",
	description:
		"Deletes the project with its documents and its conversations (with their messages, generations and search entries); it cannot be restored. The running generations of its conversations are aborted first. Blobs nothing else refers to are deleted afterwards, once no generation runs. Fails with 409 not_deleted when the project is not in the trash.",
	request: { params: IdParamSchema },
	responses: {
		204: { description: "Deleted" },
		...errorResponses({ 404: ["not_found"], 409: ["not_deleted"] }),
	},
});

const listDocumentsRoute = createRoute({
	method: "get",
	path: "/projects/{id}/documents",
	tags,
	summary: "List a project's documents (by name, without their text)",
	request: { params: IdParamSchema },
	responses: {
		200: {
			description: "The documents",
			content: { "application/json": { schema: ProjectDocumentListSchema } },
		},
		...errorResponses({ 404: ["not_found"] }),
	},
});

const createDocumentRoute = createRoute({
	method: "post",
	path: "/projects/{id}/documents",
	tags,
	summary: "Create a text document",
	description:
		"Fails with 415 unsupported_media_type when `mediaType` is not a text type, 413 document_too_large beyond 5 MB of UTF-8 and 409 project_deleted for a project in the trash.",
	request: {
		params: IdParamSchema,
		body: {
			content: {
				"application/json": { schema: CreateProjectDocumentBodySchema },
			},
			required: true,
		},
	},
	responses: {
		201: {
			description: "The created document",
			content: { "application/json": { schema: ProjectDocumentSchema } },
		},
		...errorResponses(BODY_ERRORS, {
			404: ["not_found"],
			409: ["project_deleted"],
			413: ["document_too_large"],
		}),
	},
});

const uploadDocumentRoute = createRoute({
	method: "post",
	path: "/projects/{id}/documents/upload",
	tags,
	summary: "Upload a text or PDF file as a document",
	description:
		"The text of a PDF is extracted now; a PDF without text (such as a scan) is accepted with no text. Fails with 400 bad_request without a `file` field holding a file, 415 unsupported_media_type for other formats, 413 document_too_large beyond the size limits (the whole request is refused before it is read when it is larger than the largest file accepted), 400 invalid_document for text that is not UTF-8 or a PDF that cannot be read, and 409 project_deleted for a project in the trash.",
	middleware: [
		bodyLimit({
			maxSize: UPLOAD_MAX_BYTES,
			onError: () => {
				throw new ApiError(
					413,
					"document_too_large",
					`The request exceeds ${UPLOAD_MAX_BYTES} bytes`,
				);
			},
		}),
	],
	request: {
		params: IdParamSchema,
		body: {
			content: {
				"multipart/form-data": { schema: UploadProjectDocumentBodySchema },
			},
			required: true,
		},
	},
	responses: {
		201: {
			description: "The created document",
			content: { "application/json": { schema: ProjectDocumentSchema } },
		},
		...errorResponses(BODY_ERRORS, {
			400: ["invalid_document"],
			404: ["not_found"],
			409: ["project_deleted"],
			413: ["document_too_large"],
		}),
	},
});

const getDocumentRoute = createRoute({
	method: "get",
	path: "/projects/{id}/documents/{documentId}",
	tags,
	summary: "Get a document with its extracted text",
	description:
		"The original file is at `GET /api/blobs/{fileHash}`. A document of another project is not found.",
	request: { params: ProjectDocumentParamSchema },
	responses: {
		200: {
			description: "The document and its text",
			content: {
				"application/json": { schema: ProjectDocumentDetailSchema },
			},
		},
		...errorResponses({ 404: ["not_found"] }),
	},
});

const updateDocumentRoute = createRoute({
	method: "patch",
	path: "/projects/{id}/documents/{documentId}",
	tags,
	summary: "Rename a document or replace the text of a text document",
	description:
		"Fails with 409 document_not_editable when `text` is given for a document that is not text (a PDF), changing nothing, 413 document_too_large beyond 5 MB of UTF-8 and 409 project_deleted for a project in the trash.",
	request: {
		params: ProjectDocumentParamSchema,
		body: {
			content: {
				"application/json": { schema: UpdateProjectDocumentBodySchema },
			},
			required: true,
		},
	},
	responses: {
		200: {
			description: "The updated document",
			content: { "application/json": { schema: ProjectDocumentSchema } },
		},
		...errorResponses(BODY_ERRORS, {
			404: ["not_found"],
			409: ["document_not_editable", "project_deleted"],
			413: ["document_too_large"],
		}),
	},
});

const deleteDocumentRoute = createRoute({
	method: "delete",
	path: "/projects/{id}/documents/{documentId}",
	tags,
	summary: "Delete a document",
	description: "Fails with 409 project_deleted for a project in the trash.",
	request: { params: ProjectDocumentParamSchema },
	responses: {
		204: { description: "Deleted" },
		...errorResponses({ 404: ["not_found"], 409: ["project_deleted"] }),
	},
});

function projectView(row: ProjectWithActivity): z.infer<typeof ProjectSchema> {
	return {
		id: row.id,
		name: row.name,
		presetId: row.presetId,
		instructions: row.instructions,
		createdAt: row.createdAt,
		updatedAt: row.updatedAt,
		deletedAt: row.deletedAt,
		lastActivityAt: row.lastActivityAt,
		documentCount: row.documentCount,
		conversationCount: row.conversationCount,
	};
}

function documentView(
	row: ProjectDocument,
): z.infer<typeof ProjectDocumentSchema> {
	return {
		id: row.id,
		projectId: row.projectId,
		name: row.name,
		mediaType: row.mediaType,
		fileHash: row.fileHash,
		textHash: row.textHash,
		chars: row.textChars,
		editable: isTextMediaType(row.mediaType),
		createdAt: row.createdAt,
		updatedAt: row.updatedAt,
	};
}

// The file name as a document name: trimmed, and cut at the length a
// document name may have without splitting a code point.
function documentName(fileName: string): string {
	const chars = Array.from(fileName.trim());
	let name = chars.join("");
	while (name.length > PROJECT_DOCUMENT_NAME_MAX_LENGTH) {
		chars.pop();
		name = chars.join("");
	}
	return name.trimEnd();
}

export function projectRoutes(deps: AppDeps) {
	const { db, runner, events } = deps;
	const publish = (projectId: string) =>
		events.publish({ type: "project", projectId });
	const publishConversations = (ids: readonly string[]) => {
		for (const id of ids) {
			events.publish({ type: "conversation", id, detail: true });
		}
	};
	return createRouter()
		.openapi(listRoute, (c) => {
			const { state } = c.req.valid("query");
			return c.json(
				{ items: listProjects(db, { state }).map(projectView) },
				200,
			);
		})
		.openapi(createProjectRoute, (c) => {
			const project = createProject(db, c.req.valid("json"));
			publish(project.id);
			return c.json(projectView(getProject(db, project.id)), 201);
		})
		.openapi(getRoute, (c) => {
			const { id } = c.req.valid("param");
			return c.json(projectView(getProject(db, id)), 200);
		})
		.openapi(updateRoute, (c) => {
			const { id } = c.req.valid("param");
			updateProject(db, id, c.req.valid("json"));
			publish(id);
			return c.json(projectView(getProject(db, id)), 200);
		})
		.openapi(deleteRoute, (c) => {
			const { id } = c.req.valid("param");
			publishConversations(trashProject(db, id));
			publish(id);
			return c.body(null, 204);
		})
		.openapi(restoreRoute, (c) => {
			const { id } = c.req.valid("param");
			const { project, restored } = restoreProject(db, id);
			publishConversations(restored);
			publish(id);
			return c.json(projectView(project), 200);
		})
		.openapi(purgeRoute, async (c) => {
			const { id } = c.req.valid("param");
			await runner.purgeProject(id);
			return c.body(null, 204);
		})
		.openapi(listDocumentsRoute, (c) => {
			const { id } = c.req.valid("param");
			return c.json(
				{ items: listProjectDocuments(db, id).map(documentView) },
				200,
			);
		})
		.openapi(createDocumentRoute, (c) => {
			const { id } = c.req.valid("param");
			const document = createTextProjectDocument(db, {
				projectId: id,
				...c.req.valid("json"),
			});
			publish(id);
			return c.json(documentView(document), 201);
		})
		.openapi(
			uploadDocumentRoute,
			async (c) => {
				const { id } = c.req.valid("param");
				const { file } = c.req.valid("form");
				const name = documentName(file.name);
				if (name === "") {
					throw new ApiError(400, "bad_request", "The file has no name");
				}
				const document = await uploadProjectDocument(db, {
					projectId: id,
					name,
					contentType: file.type,
					bytes: new Uint8Array(await file.arrayBuffer()),
					signal: c.req.raw.signal,
				});
				publish(id);
				return c.json(documentView(document), 201);
			},
			(result, c) => {
				if (result.success) return;
				if (result.target === "form") {
					throw new ApiError(
						400,
						"bad_request",
						"The request needs one `file` field holding a file",
					);
				}
				return errorResponse(c, validationError(result.error, result.target));
			},
		)
		.openapi(getDocumentRoute, (c) => {
			const { id, documentId } = c.req.valid("param");
			const { document, text } = getProjectDocumentText(db, id, documentId);
			return c.json({ ...documentView(document), text }, 200);
		})
		.openapi(updateDocumentRoute, (c) => {
			const { id, documentId } = c.req.valid("param");
			const { name, text } = c.req.valid("json");
			const document = db.transaction(() => {
				let updated =
					text === undefined
						? undefined
						: updateProjectDocumentText(db, id, documentId, text);
				if (name !== undefined) {
					updated = renameProjectDocument(db, id, documentId, name);
				}
				return updated ?? getProjectDocument(db, id, documentId);
			});
			publish(id);
			if (text !== undefined) void runner.deleteUnusedBlobs();
			return c.json(documentView(document), 200);
		})
		.openapi(deleteDocumentRoute, (c) => {
			const { id, documentId } = c.req.valid("param");
			deleteProjectDocument(db, id, documentId);
			publish(id);
			void runner.deleteUnusedBlobs();
			return c.body(null, 204);
		});
}
