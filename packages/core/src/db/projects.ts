import {
	and,
	asc,
	desc,
	eq,
	getTableColumns,
	inArray,
	isNotNull,
	isNull,
	sql,
} from "drizzle-orm";
import type { ProjectListState } from "../shared/projects.ts";
import { uuidv7 } from "../uuid.ts";
import type { Db } from "./database.ts";
import { RepositoryError } from "./errors.ts";
import {
	conversations,
	generations,
	messages,
	type Project,
	type ProjectDocument,
	type ProjectDocumentChunk,
	projectDocumentChunks,
	projectDocuments,
	projects,
} from "./schema.ts";

export type ProjectWithActivity = Project & {
	// The newest updated_at of the project's conversations out of the trash, or
	// created_at when there is none.
	lastActivityAt: number;
	documentCount: number;
	// The project's conversations out of the trash or moved there with it
	// (those that restoring the project brings back).
	conversationCount: number;
};

// Written as plain SQL: drizzle leaves column names unqualified in a
// single-table select, which breaks the correlated subqueries.
const lastActivityAt = sql<number>`coalesce((select max(c.updated_at) from conversations c where c.project_id = projects.id and c.deleted_at is null), projects.created_at)`;

const columnsWithActivity = {
	...getTableColumns(projects),
	lastActivityAt,
	documentCount: sql<number>`(select count(*) from project_documents d where d.project_id = projects.id)`,
	conversationCount: sql<number>`(select count(*) from conversations c where c.project_id = projects.id and (c.deleted_at is null or c.deleted_with_project))`,
};

export type CreateProjectInput = {
	name: string;
	presetId?: string | null;
	instructions?: string | null;
	now?: number;
};

export function createProject(db: Db, input: CreateProjectInput): Project {
	const now = input.now ?? Date.now();
	return db
		.insert(projects)
		.values({
			id: uuidv7(now),
			name: input.name,
			presetId: input.presetId ?? null,
			instructions: input.instructions ?? null,
			createdAt: now,
			updatedAt: now,
		})
		.returning()
		.get();
}

// Whether the project exists, in the trash or not.
export function projectExists(db: Db, id: string): boolean {
	return projectState(db, id) !== undefined;
}

// undefined when the project does not exist.
export function projectState(
	db: Db,
	id: string,
): "active" | "deleted" | undefined {
	const row = db
		.select({ deletedAt: projects.deletedAt })
		.from(projects)
		.where(eq(projects.id, id))
		.get();
	if (row === undefined) return undefined;
	return row.deletedAt === null ? "active" : "deleted";
}

function notFound(id: string): RepositoryError {
	return new RepositoryError("not_found", `project ${id} not found`);
}

function projectDeleted(id: string): RepositoryError {
	return new RepositoryError(
		"project_deleted",
		`project ${id} is in the trash`,
	);
}

// Throws RepositoryError not_found, or project_deleted when the project is in
// the trash, where it and its documents cannot be changed.
export function checkProjectEditable(db: Db, id: string): void {
	const state = projectState(db, id);
	if (state === undefined) throw notFound(id);
	if (state === "deleted") throw projectDeleted(id);
}

// Also gives projects in the trash. Throws RepositoryError not_found.
export function getProject(db: Db, id: string): ProjectWithActivity {
	const row = db
		.select(columnsWithActivity)
		.from(projects)
		.where(eq(projects.id, id))
		.get();
	if (row === undefined) throw notFound(id);
	return row;
}

// The projects out of the trash (default), newest activity first, or those in
// it, the most recently deleted first (ties: id descending).
export function listProjects(
	db: Db,
	options: { state?: ProjectListState } = {},
): ProjectWithActivity[] {
	const query = db.select(columnsWithActivity).from(projects);
	return options.state === "deleted"
		? query
				.where(isNotNull(projects.deletedAt))
				.orderBy(desc(projects.deletedAt), desc(projects.id))
				.all()
		: query
				.where(isNull(projects.deletedAt))
				.orderBy(desc(lastActivityAt), desc(projects.id))
				.all();
}

export type UpdateProjectInput = {
	name?: string;
	presetId?: string | null;
	instructions?: string | null;
	now?: number;
};

// Throws RepositoryError not_found, project_deleted.
export function updateProject(
	db: Db,
	id: string,
	input: UpdateProjectInput,
): Project {
	const values: Partial<typeof projects.$inferInsert> = {};
	if (input.name !== undefined) values.name = input.name;
	if (input.presetId !== undefined) values.presetId = input.presetId;
	if (input.instructions !== undefined) {
		values.instructions = input.instructions;
	}
	return db.transaction(() => {
		checkProjectEditable(db, id);
		const updated =
			Object.keys(values).length === 0
				? db.select().from(projects).where(eq(projects.id, id)).get()
				: db
						.update(projects)
						.set({ ...values, updatedAt: input.now ?? Date.now() })
						.where(eq(projects.id, id))
						.returning()
						.get();
		if (updated === undefined) throw notFound(id);
		return updated;
	});
}

// Moves the project to the trash, with its conversations out of the trash,
// which stay in the project and are marked deleted_with_project. Its
// documents are kept. Returns the ids of the conversations moved to the
// trash (none when the project already was there). Throws RepositoryError
// not_found.
export function trashProject(
	db: Db,
	id: string,
	now: number = Date.now(),
): string[] {
	return db.transaction(() => {
		const state = projectState(db, id);
		if (state === undefined) throw notFound(id);
		if (state === "deleted") return [];
		db.update(projects)
			.set({ deletedAt: now })
			.where(eq(projects.id, id))
			.run();
		return db
			.update(conversations)
			.set({ deletedAt: now, deletedWithProject: true })
			.where(
				and(eq(conversations.projectId, id), isNull(conversations.deletedAt)),
			)
			.returning({ id: conversations.id })
			.all()
			.map((row) => row.id);
	});
}

// Takes the project out of the trash with the conversations moved there with
// it; those moved to the trash on their own stay there. Does nothing for a
// project out of the trash. Returns the project and the ids of the restored
// conversations. Throws RepositoryError not_found.
export function restoreProject(
	db: Db,
	id: string,
): { project: ProjectWithActivity; restored: string[] } {
	return db.transaction(() => {
		const state = projectState(db, id);
		if (state === undefined) throw notFound(id);
		if (state === "active")
			return { project: getProject(db, id), restored: [] };
		db.update(projects)
			.set({ deletedAt: null })
			.where(eq(projects.id, id))
			.run();
		const restored = db
			.update(conversations)
			.set({ deletedAt: null, deletedWithProject: false })
			.where(
				and(
					eq(conversations.projectId, id),
					eq(conversations.deletedWithProject, true),
				),
			)
			.returning({ id: conversations.id })
			.all()
			.map((row) => row.id);
		return { project: getProject(db, id), restored };
	});
}

// The ids of the project's conversations, in the trash or not.
export function listProjectConversationIds(db: Db, id: string): string[] {
	return db
		.select({ id: conversations.id })
		.from(conversations)
		.where(eq(conversations.projectId, id))
		.all()
		.map((row) => row.id);
}

// Throws RepositoryError: not_found, or not_deleted when the project is not
// in the trash.
export function checkProjectPurgeable(db: Db, id: string): void {
	const state = projectState(db, id);
	if (state === undefined) throw notFound(id);
	if (state === "active") {
		throw new RepositoryError(
			"not_deleted",
			`project ${id} is not in the trash`,
		);
	}
}

// Deletes a project in the trash with its documents and conversations (their
// messages, generations and search documents), see checkProjectPurgeable for
// the errors. Returns the ids of the deleted conversations and generations.
export function purgeProject(
	db: Db,
	id: string,
): { conversationIds: string[]; generationIds: string[] } {
	return db.transaction(() => {
		checkProjectPurgeable(db, id);
		const conversationIds = listProjectConversationIds(db, id);
		const inProject = db
			.select({ id: conversations.id })
			.from(conversations)
			.where(eq(conversations.projectId, id));
		const generationIds = db
			.select({ id: generations.id })
			.from(generations)
			.where(inArray(generations.conversationId, inProject))
			.all()
			.map((row) => row.id);
		// Deleting a long chain of messages through the parent_id cascade
		// exceeds SQLite's trigger depth limit.
		db.update(messages)
			.set({ parentId: null })
			.where(inArray(messages.conversationId, inProject))
			.run();
		db.delete(conversations).where(eq(conversations.projectId, id)).run();
		db.delete(projects).where(eq(projects.id, id)).run();
		return { conversationIds, generationIds };
	});
}

function documentNotFound(projectId: string, id: string): RepositoryError {
	return new RepositoryError(
		"not_found",
		`document ${id} not found in project ${projectId}`,
	);
}

export type CreateProjectDocumentInput = {
	projectId: string;
	name: string;
	mediaType: string;
	fileHash: string;
	textHash: string;
	textChars: number;
	now?: number;
};

// Throws RepositoryError not_found when the project does not exist,
// project_deleted when it is in the trash.
export function createProjectDocument(
	db: Db,
	input: CreateProjectDocumentInput,
): ProjectDocument {
	const now = input.now ?? Date.now();
	return db.transaction(() => {
		checkProjectEditable(db, input.projectId);
		return db
			.insert(projectDocuments)
			.values({
				id: uuidv7(now),
				projectId: input.projectId,
				name: input.name,
				mediaType: input.mediaType,
				fileHash: input.fileHash,
				textHash: input.textHash,
				textChars: input.textChars,
				createdAt: now,
				updatedAt: now,
			})
			.returning()
			.get();
	});
}

// Throws RepositoryError not_found, also for a document of another project.
export function getProjectDocument(
	db: Db,
	projectId: string,
	id: string,
): ProjectDocument {
	const row = db
		.select()
		.from(projectDocuments)
		.where(
			and(
				eq(projectDocuments.id, id),
				eq(projectDocuments.projectId, projectId),
			),
		)
		.get();
	if (row === undefined) throw documentNotFound(projectId, id);
	return row;
}

// Ordered by name, then id. Throws RepositoryError not_found when the
// project does not exist.
export function listProjectDocuments(
	db: Db,
	projectId: string,
): ProjectDocument[] {
	return db.transaction(() => {
		if (!projectExists(db, projectId)) throw notFound(projectId);
		return db
			.select()
			.from(projectDocuments)
			.where(eq(projectDocuments.projectId, projectId))
			.orderBy(asc(projectDocuments.name), asc(projectDocuments.id))
			.all();
	});
}

export type UpdateProjectDocumentInput = {
	name?: string;
	mediaType?: string;
	fileHash?: string;
	textHash?: string;
	textChars?: number;
	now?: number;
};

// Throws RepositoryError not_found, also for a document of another project,
// and project_deleted when the project is in the trash.
export function updateProjectDocument(
	db: Db,
	projectId: string,
	id: string,
	input: UpdateProjectDocumentInput,
): ProjectDocument {
	const { now, ...values } = input;
	const where = and(
		eq(projectDocuments.id, id),
		eq(projectDocuments.projectId, projectId),
	);
	const changed = Object.values(values).some((value) => value !== undefined);
	return db.transaction(() => {
		checkProjectEditable(db, projectId);
		const updated = changed
			? db
					.update(projectDocuments)
					.set({ ...values, updatedAt: now ?? Date.now() })
					.where(where)
					.returning()
					.get()
			: db.select().from(projectDocuments).where(where).get();
		if (updated === undefined) throw documentNotFound(projectId, id);
		return updated;
	});
}

// Deletes the document with its chunks. Throws RepositoryError not_found,
// also for a document of another project, and project_deleted when the
// project is in the trash.
export function deleteProjectDocument(
	db: Db,
	projectId: string,
	id: string,
): void {
	db.transaction(() => {
		checkProjectEditable(db, projectId);
		const deleted = db
			.delete(projectDocuments)
			.where(
				and(
					eq(projectDocuments.id, id),
					eq(projectDocuments.projectId, projectId),
				),
			)
			.returning({ id: projectDocuments.id })
			.get();
		if (deleted === undefined) throw documentNotFound(projectId, id);
	});
}

export type DocumentChunkInput = {
	// Where the chunk starts in the extracted text, in code points.
	offset: number;
	body: string;
};

const CHUNK_INSERT_BATCH = 1000;

// Replaces the chunks of a document. Throws RepositoryError not_found when
// the document does not exist, project_deleted when its project is in the
// trash.
export function replaceDocumentChunks(
	db: Db,
	documentId: string,
	chunks: readonly DocumentChunkInput[],
): void {
	db.transaction(() => {
		const document = db
			.select({ projectId: projectDocuments.projectId })
			.from(projectDocuments)
			.where(eq(projectDocuments.id, documentId))
			.get();
		if (document === undefined) {
			throw new RepositoryError(
				"not_found",
				`document ${documentId} not found`,
			);
		}
		checkProjectEditable(db, document.projectId);
		db.delete(projectDocumentChunks)
			.where(eq(projectDocumentChunks.documentId, documentId))
			.run();
		// In batches, as a statement takes at most 32766 parameters.
		for (let i = 0; i < chunks.length; i += CHUNK_INSERT_BATCH) {
			db.insert(projectDocumentChunks)
				.values(
					chunks.slice(i, i + CHUNK_INSERT_BATCH).map((chunk) => ({
						documentId,
						offset: chunk.offset,
						body: chunk.body,
					})),
				)
				.run();
		}
	});
}

// Ordered by offset.
export function listDocumentChunks(
	db: Db,
	documentId: string,
): ProjectDocumentChunk[] {
	return db
		.select()
		.from(projectDocumentChunks)
		.where(eq(projectDocumentChunks.documentId, documentId))
		.orderBy(asc(projectDocumentChunks.offset))
		.all();
}
