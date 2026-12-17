import { and, asc, desc, eq, getTableColumns, isNull, sql } from "drizzle-orm";
import { uuidv7 } from "../uuid.ts";
import type { Db } from "./database.ts";
import { RepositoryError } from "./errors.ts";
import {
	conversations,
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
};

// Written as plain SQL: drizzle leaves column names unqualified in a
// single-table select, which breaks the correlated subqueries.
const lastActivityAt = sql<number>`coalesce((select max(c.updated_at) from conversations c where c.project_id = projects.id and c.deleted_at is null), projects.created_at)`;

const columnsWithActivity = {
	...getTableColumns(projects),
	lastActivityAt,
	documentCount: sql<number>`(select count(*) from project_documents d where d.project_id = projects.id)`,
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

export function projectExists(db: Db, id: string): boolean {
	return (
		db
			.select({ id: projects.id })
			.from(projects)
			.where(eq(projects.id, id))
			.get() !== undefined
	);
}

function notFound(id: string): RepositoryError {
	return new RepositoryError("not_found", `project ${id} not found`);
}

// Throws RepositoryError not_found.
export function getProject(db: Db, id: string): ProjectWithActivity {
	const row = db
		.select(columnsWithActivity)
		.from(projects)
		.where(eq(projects.id, id))
		.get();
	if (row === undefined) throw notFound(id);
	return row;
}

// Every project, newest activity first (ties: id descending).
export function listProjects(db: Db): ProjectWithActivity[] {
	return db
		.select(columnsWithActivity)
		.from(projects)
		.orderBy(desc(lastActivityAt), desc(projects.id))
		.all();
}

export type UpdateProjectInput = {
	name?: string;
	presetId?: string | null;
	instructions?: string | null;
	now?: number;
};

// Throws RepositoryError not_found.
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
}

// Moves the project's conversations out of the trash into it, then deletes
// the project with its documents (the conversations are left out of any
// project). Returns the ids of the conversations moved to the trash. Throws
// RepositoryError not_found.
export function deleteProject(
	db: Db,
	id: string,
	now: number = Date.now(),
): string[] {
	return db.transaction(() => {
		if (!projectExists(db, id)) throw notFound(id);
		const trashed = db
			.update(conversations)
			.set({ deletedAt: now })
			.where(
				and(eq(conversations.projectId, id), isNull(conversations.deletedAt)),
			)
			.returning({ id: conversations.id })
			.all()
			.map((row) => row.id);
		db.delete(projects).where(eq(projects.id, id)).run();
		return trashed;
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

// Throws RepositoryError not_found when the project does not exist.
export function createProjectDocument(
	db: Db,
	input: CreateProjectDocumentInput,
): ProjectDocument {
	const now = input.now ?? Date.now();
	return db.transaction(() => {
		if (!projectExists(db, input.projectId)) throw notFound(input.projectId);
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

// Throws RepositoryError not_found, also for a document of another project.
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
}

// Deletes the document with its chunks. Throws RepositoryError not_found,
// also for a document of another project.
export function deleteProjectDocument(
	db: Db,
	projectId: string,
	id: string,
): void {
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
}

export type DocumentChunkInput = {
	// Where the chunk starts in the extracted text, in code points.
	offset: number;
	body: string;
};

const CHUNK_INSERT_BATCH = 1000;

// Replaces the chunks of a document. Throws RepositoryError not_found when
// the document does not exist.
export function replaceDocumentChunks(
	db: Db,
	documentId: string,
	chunks: readonly DocumentChunkInput[],
): void {
	db.transaction(() => {
		const document = db
			.select({ id: projectDocuments.id })
			.from(projectDocuments)
			.where(eq(projectDocuments.id, documentId))
			.get();
		if (document === undefined) {
			throw new RepositoryError(
				"not_found",
				`document ${documentId} not found`,
			);
		}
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
