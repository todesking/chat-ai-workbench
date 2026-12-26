import type { AppEventPublisher } from "../app-event-bus.ts";
import type { Db } from "../db/database.ts";
import type { GenerationRunner } from "../generation/runner.ts";
import type { GenerationConfigSource } from "../generation/types.ts";
import type { Logger } from "../logger.ts";
import { Conversations } from "./conversations.ts";
import { Projects } from "./projects.ts";
import { UnusedBlobs } from "./unused-blobs.ts";

export type OperationsOptions = {
	db: Db;
	config: GenerationConfigSource;
	events: AppEventPublisher;
	runner: Pick<
		GenerationRunner,
		"checkOpen" | "startReply" | "stopConversations" | "forget" | "whenIdle"
	>;
	now?: () => number;
	logger?: Logger;
};

export type Operations = {
	conversations: Conversations;
	projects: Projects;
	unusedBlobs: UnusedBlobs;
};

export function createOperations(options: OperationsOptions): Operations {
	const unusedBlobs = new UnusedBlobs(options);
	return {
		conversations: new Conversations({ ...options, unusedBlobs }),
		projects: new Projects({ ...options, unusedBlobs }),
		unusedBlobs,
	};
}
