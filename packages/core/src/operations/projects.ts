import type { AppEventPublisher } from "../app-event-bus.ts";
import type { Db } from "../db/database.ts";
import {
	type CreateProjectInput,
	createProject,
	deleteProjectDocument,
	getProjectDocument,
	type ProjectWithActivity,
	restoreProject,
	trashProject,
	type UpdateProjectInput,
	updateProject,
} from "../db/projects.ts";
import type { Project, ProjectDocument } from "../db/schema.ts";
import type { GenerationRunner } from "../generation/runner.ts";
import {
	type CreateTextProjectDocumentInput,
	createTextProjectDocument,
	renameProjectDocument,
	type UploadProjectDocumentInput,
	updateProjectDocumentText,
	uploadProjectDocument,
} from "../projects/documents.ts";

export type ProjectsOptions = {
	db: Db;
	events: AppEventPublisher;
	// Deletes the blobs that changed and deleted documents leave behind.
	blobs: Pick<GenerationRunner, "deleteUnusedBlobs">;
	now?: () => number;
};

// The changes of projects and their documents, each reported once it has been
// written. They throw what the functions they call throw, and then report
// nothing.
export class Projects {
	readonly #db: Db;
	readonly #events: AppEventPublisher;
	readonly #blobs: ProjectsOptions["blobs"];
	readonly #now: () => number;

	constructor(options: ProjectsOptions) {
		this.#db = options.db;
		this.#events = options.events;
		this.#blobs = options.blobs;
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

	// Changes both the name and the text, or neither when one of them fails.
	updateDocument(
		projectId: string,
		id: string,
		{ name, text }: { name?: string; text?: string },
	): ProjectDocument {
		const now = this.#now();
		const document = this.#db.transaction(() => {
			let updated =
				text === undefined
					? undefined
					: updateProjectDocumentText(this.#db, projectId, id, text, now);
			if (name !== undefined) {
				updated = renameProjectDocument(this.#db, projectId, id, name, now);
			}
			return updated ?? getProjectDocument(this.#db, projectId, id);
		});
		this.#changed(projectId);
		if (text !== undefined) void this.#blobs.deleteUnusedBlobs();
		return document;
	}

	deleteDocument(projectId: string, id: string): void {
		deleteProjectDocument(this.#db, projectId, id);
		this.#changed(projectId);
		void this.#blobs.deleteUnusedBlobs();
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
