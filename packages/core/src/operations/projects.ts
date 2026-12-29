import type { AppEventPublisher } from "../app-event-bus.ts";
import type { Db } from "../db/database.ts";
import {
	type CreateProjectInput,
	createProject,
	deleteProjectDocument,
	listProjectConversationIds,
	type ProjectWithActivity,
	requireProjectDocument,
	restoreProject,
	trashProject,
	type UpdateProjectInput,
	updateProject,
} from "../db/projects.ts";
import { checkProjectPurgeable, purgeProject } from "../db/purge.ts";
import type { Project, ProjectDocument } from "../db/schema.ts";
import type { GenerationRunner } from "../generation/runner.ts";
import {
	type CreateTextProjectDocumentInput,
	changeProjectDocumentType,
	createTextProjectDocument,
	renameProjectDocument,
	type UploadProjectDocumentInput,
	updateProjectDocumentText,
	uploadProjectDocument,
} from "../projects/documents.ts";
import type { UnusedBlobs } from "./unused-blobs.ts";

export type ProjectsOptions = {
	db: Db;
	events: AppEventPublisher;
	runner: Pick<GenerationRunner, "stopConversations" | "forget">;
	unusedBlobs: UnusedBlobs;
	now?: () => number;
};

// The changes of projects and their documents, each reported once it has been
// written. They throw what the functions they call throw, and then report
// nothing.
export class Projects {
	readonly #db: Db;
	readonly #events: AppEventPublisher;
	readonly #runner: ProjectsOptions["runner"];
	readonly #unusedBlobs: UnusedBlobs;
	readonly #now: () => number;

	constructor(options: ProjectsOptions) {
		this.#db = options.db;
		this.#events = options.events;
		this.#runner = options.runner;
		this.#unusedBlobs = options.unusedBlobs;
		this.#now = options.now ?? Date.now;
	}

	create(input: Omit<CreateProjectInput, "now">): Project {
		const project = createProject(this.#db, { ...input, now: this.#now() });
		this.#changed(project.id);
		return project;
	}

	update(id: string, input: Omit<UpdateProjectInput, "now">): Project {
		const project = updateProject(this.#db, id, { ...input, now: this.#now() });
		this.#changed(id);
		return project;
	}

	trash(id: string): void {
		const conversationIds = trashProject(this.#db, id, this.#now());
		this.#conversationsChanged(conversationIds);
		this.#changed(id);
	}

	restore(id: string): ProjectWithActivity {
		const { project, restored } = restoreProject(this.#db, id);
		this.#conversationsChanged(restored);
		this.#changed(id);
		return project;
	}

	// Deletes a project in the trash with its documents and conversations and
	// everything recorded in them, like Conversations.purge. Throws
	// RepositoryError: not_found, not_deleted.
	purge(id: string): Promise<void> {
		return this.#runner.stopConversations(
			() => {
				checkProjectPurgeable(this.#db, id);
				return listProjectConversationIds(this.#db, id);
			},
			() => {
				const { conversationIds, generationIds } = purgeProject(this.#db, id);
				this.#runner.forget(generationIds);
				this.#conversationsChanged(conversationIds);
				this.#changed(id);
				void this.#unusedBlobs.delete();
			},
		);
	}

	createTextDocument(
		input: Omit<CreateTextProjectDocumentInput, "now">,
	): ProjectDocument {
		const document = createTextProjectDocument(this.#db, {
			...input,
			now: this.#now(),
		});
		this.#changed(input.projectId);
		return document;
	}

	async uploadDocument(
		input: Omit<UploadProjectDocumentInput, "now">,
	): Promise<ProjectDocument> {
		const document = await uploadProjectDocument(this.#db, {
			...input,
			now: this.#now,
		});
		this.#changed(input.projectId);
		return document;
	}

	// Changes all that is given, or nothing when one of the changes fails.
	updateDocument(
		projectId: string,
		id: string,
		{
			name,
			text,
			mediaType,
		}: { name?: string; text?: string; mediaType?: string },
	): ProjectDocument {
		const now = this.#now();
		const document = this.#db.transaction(() => {
			let updated: ProjectDocument | undefined;
			// Before the text, whose blob is stored with the document's type.
			if (mediaType !== undefined) {
				updated = changeProjectDocumentType(
					this.#db,
					projectId,
					id,
					mediaType,
					now,
				);
			}
			if (text !== undefined) {
				updated = updateProjectDocumentText(this.#db, projectId, id, text, now);
			}
			if (name !== undefined) {
				updated = renameProjectDocument(this.#db, projectId, id, name, now);
			}
			return updated ?? requireProjectDocument(this.#db, projectId, id);
		});
		this.#changed(projectId);
		if (text !== undefined) void this.#unusedBlobs.delete();
		return document;
	}

	deleteDocument(projectId: string, id: string): void {
		deleteProjectDocument(this.#db, projectId, id);
		this.#changed(projectId);
		void this.#unusedBlobs.delete();
	}

	#changed(projectId: string): void {
		this.#events.publish({ type: "project", projectId });
	}

	#conversationsChanged(ids: readonly string[]): void {
		for (const id of ids) {
			this.#events.publish({ type: "conversation", id, detail: true });
		}
	}
}
