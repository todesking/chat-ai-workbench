import type { AppEventPublisher } from "../app-event-bus.ts";
import type { Providers } from "../config/providers.ts";
import type { ConfigStore } from "../config/store.ts";
import { deleteUnreferencedBlobs } from "../db/blobs.ts";
import { checkPurgeable, purgeConversation } from "../db/conversations.ts";
import type { Db } from "../db/database.ts";
import {
	checkProjectPurgeable,
	listProjectConversationIds,
	purgeProject,
} from "../db/projects.ts";
import type { Generation, Message } from "../db/schema.ts";
import { errorMessage } from "../error-message.ts";
import { toEventIterator } from "../event-iterator.ts";
import { streamLlm as defaultStreamLlm } from "../llm/adapter.ts";
import type { LlmAdapterOptions, LlmRequest, LlmStream } from "../llm/types.ts";
import { consoleLogger, type Logger } from "../logger.ts";
import type { SettingsRequest } from "../settings-resolution.ts";
import type { MessageContent } from "../shared/content.ts";
import type { MessageAside, MessageRole } from "../shared/conversation.ts";
import type { GenerationEvent } from "../shared/generation-events.ts";
import { defaultToolRegistry } from "../tools/builtin.ts";
import type { ToolRegistry } from "../tools/registry.ts";
import type { ToolFetch } from "../tools/types.ts";
import { defaultToolFetch } from "../tools/web-fetch/guarded-fetch.ts";
import { GenerationRequestError } from "./errors.ts";
import { GenerationEventHub } from "./event-hub.ts";
import type {
	GenerationEventBuffer,
	GenerationEventObserver,
} from "./events.ts";
import {
	type ExecutionEnvironment,
	GenerationExecution,
	type Outcome,
} from "./execution.ts";
import { prepareMessages } from "./prepare.ts";
import { withProjectDocumentTools } from "./project-context.ts";
import { GenerationRecorder } from "./recorder.ts";
import { TitleGenerations } from "./title.ts";

export type GenerationConfigSource = Pick<ConfigStore, "getConfig">;

export type GenerationProviderSource = Pick<
	Providers,
	"resolve" | "invalidate" | "resolveToolApiKey" | "invalidateToolApiKey"
>;

export type StreamLlmFunction = (request: LlmRequest) => LlmStream;

export const DEFAULT_FLUSH_INTERVAL_MS = 1000;
export const DEFAULT_EVENT_RETENTION_MS = 60_000;

export type GenerationRunnerOptions = {
	db: Db;
	config: GenerationConfigSource;
	providers: GenerationProviderSource;
	// Defaults to the AI SDK adapter with `adapterOptions`.
	streamLlm?: StreamLlmFunction;
	adapterOptions?: LlmAdapterOptions;
	// The tools generations may enable (defaults to defaultToolRegistry). The
	// project document tools are added to replies in projects with documents,
	// so no tool may have their names.
	tools?: ToolRegistry;
	// The fetch given to tools (defaults to defaultToolFetch).
	toolFetch?: ToolFetch;
	now?: () => number;
	flushIntervalMs?: number;
	// How long the events of a finished generation stay available.
	eventRetentionMs?: number;
	// Told about started and ended generations and the conversations they
	// change.
	events?: AppEventPublisher;
	logger?: Logger;
};

export type PostMessagesInput = {
	conversationId: string;
	// Where the new node goes; null: a new root.
	parentId: string | null;
	// `aside` makes the message the root of an aside (a user message under an
	// assistant message). Nothing added inside an aside moves the active leaf.
	message?: {
		role: MessageRole;
		content: MessageContent;
		aside?: MessageAside | null;
	};
	generate?: SettingsRequest;
};

export type PostMessagesResult = {
	messages: Message[];
	generation?: { id: string; assistantMessageId: string };
};

export type SubscribeOptions = {
	// Only events with a greater seq are sent (SSE Last-Event-ID).
	after?: number;
	signal?: AbortSignal;
};

type Job = {
	conversationId: string;
	controller: AbortController;
	done: Promise<void>;
};

export { DEFAULT_MAX_STEPS } from "./execution.ts";

export class GenerationRunner {
	readonly #db: Db;
	readonly #config: GenerationConfigSource;
	readonly #providers: GenerationProviderSource;
	readonly #env: ExecutionEnvironment;
	readonly #now: () => number;
	readonly #flushIntervalMs: number;
	readonly #logger: Logger;
	readonly #jobs = new Map<string, Job>();
	readonly #events: GenerationEventHub;
	readonly #appEvents: AppEventPublisher | undefined;
	readonly #tools: ToolRegistry;
	readonly #titles: TitleGenerations;
	#closing = false;
	#blobDeletion: Promise<void> | undefined;

	constructor(options: GenerationRunnerOptions) {
		this.#db = options.db;
		this.#config = options.config;
		this.#providers = options.providers;
		const adapterOptions = options.adapterOptions;
		this.#now = options.now ?? Date.now;
		this.#flushIntervalMs =
			options.flushIntervalMs ?? DEFAULT_FLUSH_INTERVAL_MS;
		this.#events = new GenerationEventHub(
			this.#db,
			options.eventRetentionMs ?? DEFAULT_EVENT_RETENTION_MS,
		);
		this.#appEvents = options.events;
		this.#logger = options.logger ?? consoleLogger;
		this.#tools = options.tools ?? defaultToolRegistry;
		this.#env = {
			db: this.#db,
			config: this.#config,
			providers: this.#providers,
			streamLlm:
				options.streamLlm ??
				((request) => defaultStreamLlm(request, adapterOptions)),
			tools: this.#tools,
			toolsWithProjectDocuments: withProjectDocumentTools(this.#tools),
			toolFetch: options.toolFetch ?? defaultToolFetch,
			now: this.#now,
		};
		this.#titles = new TitleGenerations({
			db: this.#db,
			config: this.#config,
			now: this.#now,
			logger: this.#logger,
			start: (generation, titleBefore) =>
				this.#start(generation, null, titleBefore),
		});
	}

	// Adds the message and/or creates the generation in one transaction, then
	// starts the generation in the background.
	postMessages(input: PostMessagesInput): PostMessagesResult {
		if (input.message === undefined && input.generate === undefined) {
			throw new GenerationRequestError(
				"empty_request",
				"Either message or generate is required",
			);
		}
		if (input.generate !== undefined && this.#closing) {
			throw new GenerationRequestError(
				"shutting_down",
				"The server is shutting down",
			);
		}
		const now = this.#now();
		const config = this.#config.getConfig();
		const result = prepareMessages(this.#db, config, input, now);
		if (result.generation === undefined) {
			this.#conversationChanged(input.conversationId);
			return { messages: result.messages };
		}
		const { generation, assistant } = result.generation;
		this.#start(generation, assistant.id);
		this.#conversationChanged(input.conversationId);
		return {
			messages: result.messages,
			generation: { id: generation.id, assistantMessageId: assistant.id },
		};
	}

	// Starts a title generation from the conversation's displayed branch that
	// replaces its title (see TitleGenerations.regenerate).
	regenerateTitle(conversationId: string): Generation {
		if (this.#closing) {
			throw new GenerationRequestError(
				"shutting_down",
				"The server is shutting down",
			);
		}
		return this.#titles.regenerate(conversationId);
	}

	// The tools generations may enable.
	get tools(): ToolRegistry {
		return this.#tools;
	}

	isRunning(generationId: string): boolean {
		return this.#jobs.has(generationId);
	}

	// Returns false if the generation is not running in this process.
	abort(generationId: string): boolean {
		const job = this.#jobs.get(generationId);
		if (job === undefined) return false;
		job.controller.abort();
		return true;
	}

	// Resolves once the generation (if running) has been finalized.
	async wait(generationId: string): Promise<void> {
		await this.#jobs.get(generationId)?.done;
	}

	// Resolves once no generation is running, including ones started while
	// waiting.
	async idle(): Promise<void> {
		while (this.#jobs.size > 0) {
			await Promise.all([...this.#jobs.values()].map((job) => job.done));
		}
	}

	// Deletes a conversation in the trash with everything recorded in it. Its
	// running generations are aborted and finalized first. Then the blobs it
	// alone used are deleted, once no generation runs (not awaited).
	// Throws RepositoryError: not_found, not_deleted.
	async purgeConversation(conversationId: string): Promise<void> {
		for (;;) {
			const jobs = [...this.#jobs.values()].filter(
				(job) => job.conversationId === conversationId,
			);
			if (jobs.length === 0) break;
			checkPurgeable(this.#db, conversationId);
			for (const job of jobs) job.controller.abort();
			await Promise.all(jobs.map((job) => job.done));
		}
		// No await between the check above and the deletion: no generation of
		// the conversation can start in between.
		const generationIds = purgeConversation(this.#db, conversationId);
		this.#events.forget(generationIds);
		this.#conversationChanged(conversationId);
		void this.deleteUnusedBlobs();
	}

	// Deletes a project in the trash with its documents and conversations and
	// everything recorded in them, like purgeConversation: the running
	// generations of its conversations are aborted and finalized first.
	// Throws RepositoryError: not_found, not_deleted (before aborting
	// anything).
	async purgeProject(projectId: string): Promise<void> {
		for (;;) {
			checkProjectPurgeable(this.#db, projectId);
			const conversationIds = new Set(
				listProjectConversationIds(this.#db, projectId),
			);
			const jobs = [...this.#jobs.values()].filter((job) =>
				conversationIds.has(job.conversationId),
			);
			if (jobs.length === 0) break;
			for (const job of jobs) job.controller.abort();
			await Promise.all(jobs.map((job) => job.done));
		}
		// No await between the check above and the deletion: no generation of
		// the project's conversations can start in between.
		const { conversationIds, generationIds } = purgeProject(
			this.#db,
			projectId,
		);
		this.#events.forget(generationIds);
		for (const id of conversationIds) this.#conversationChanged(id);
		this.#appEvents?.publish({ type: "project", projectId });
		void this.deleteUnusedBlobs();
	}

	// Deletes the blobs that no message or generation output refers to. Blobs
	// saved by a running tool are not referenced yet, so this waits until no
	// generation runs. Failures are logged, never thrown.
	deleteUnusedBlobs(): Promise<void> {
		if (this.#jobs.size === 0) {
			this.#deleteUnusedBlobsNow();
			return Promise.resolve();
		}
		this.#blobDeletion ??= this.#deleteUnusedBlobsWhenIdle();
		return this.#blobDeletion;
	}

	async #deleteUnusedBlobsWhenIdle(): Promise<void> {
		while (this.#jobs.size > 0) {
			await Promise.all([...this.#jobs.values()].map((job) => job.done));
		}
		this.#blobDeletion = undefined;
		this.#deleteUnusedBlobsNow();
	}

	#deleteUnusedBlobsNow(): void {
		if (this.#closing) return;
		try {
			deleteUnreferencedBlobs(this.#db, { now: this.#now() });
		} catch (error) {
			this.#logger.warn(
				`Failed to delete unused blobs: ${errorMessage(error)}`,
			);
		}
	}

	// Without a live buffer (finished long ago, or run by an earlier server
	// process) a single event describing the stored final state is sent.
	// Throws RepositoryError(not_found) for unknown generations.
	subscribe(
		generationId: string,
		observer: GenerationEventObserver,
		after = 0,
	): () => void {
		return this.#events.subscribe(generationId, observer, after);
	}

	events(
		generationId: string,
		options: SubscribeOptions = {},
	): AsyncIterableIterator<GenerationEvent> {
		return toEventIterator(
			(observer) => this.subscribe(generationId, observer, options.after),
			options.signal,
		);
	}

	// Stops starting generations, aborts running ones, waits for them to be
	// finalized and drops the retained event buffers.
	async close(): Promise<void> {
		this.#closing = true;
		while (this.#jobs.size > 0) {
			const jobs = [...this.#jobs.values()];
			for (const job of jobs) job.controller.abort();
			await Promise.all(jobs.map((job) => job.done));
		}
		this.#events.clear();
	}

	#start(
		generation: Generation,
		messageId: string | null,
		titleBefore: string | null = null,
	): Promise<void> {
		const buffer = this.#events.open(generation, messageId);
		const controller = new AbortController();
		const job: Job = {
			conversationId: generation.conversationId,
			controller,
			done: Promise.resolve(),
		};
		this.#jobs.set(generation.id, job);
		job.done = this.#run(
			generation,
			messageId,
			titleBefore,
			buffer,
			controller.signal,
		)
			.catch((error: unknown) => {
				this.#logger.warn(
					`Generation ${generation.id} failed unexpectedly: ${errorMessage(error)}`,
				);
			})
			.finally(() => {
				this.#jobs.delete(generation.id);
				this.#events.release(generation.id);
			});
		this.#generationChanged(generation);
		return job.done;
	}

	#generationChanged({ id, conversationId }: Generation): void {
		this.#appEvents?.publish({ type: "generation", id, conversationId });
	}

	#conversationChanged(id: string): void {
		this.#appEvents?.publish({ type: "conversation", id, detail: true });
	}

	async #run(
		generation: Generation,
		messageId: string | null,
		titleBefore: string | null,
		buffer: GenerationEventBuffer,
		signal: AbortSignal,
	): Promise<void> {
		const recorder = new GenerationRecorder({
			db: this.#db,
			generation,
			messageId,
			titleBefore,
			now: this.#now,
			logger: this.#logger,
		});
		const execution = new GenerationExecution(this.#env, generation, {
			buffer,
			recorder,
			signal,
		});
		const stopFlushing = recorder.flushPeriodically(
			execution,
			this.#flushIntervalMs,
		);
		let outcome: Outcome;
		try {
			outcome = await execution.run();
		} catch (error) {
			outcome = {
				status: "error",
				error: { code: "internal_error", message: errorMessage(error) },
			};
		} finally {
			stopFlushing();
		}
		if (
			outcome.status === "error" &&
			outcome.error.code === "authentication_failed"
		) {
			// A key from a command may have expired; the next generation runs
			// the command again.
			try {
				this.#providers.invalidate(generation.provider);
			} catch (error) {
				this.#logger.warn(
					`Failed to invalidate the API key of provider ${generation.provider}: ${errorMessage(error)}`,
				);
			}
		}
		const event = recorder.finalize(execution, outcome);
		buffer.push(event);
		this.#generationChanged(generation);
		// A finished title generation has set the title, unless it was unusable
		// or the title had changed.
		if (generation.purpose === "reply" || event.type === "finished") {
			this.#conversationChanged(generation.conversationId);
		}
		if (
			event.type === "finished" &&
			generation.purpose === "reply" &&
			messageId !== null &&
			!this.#closing
		) {
			this.#titles.startAfterReply(generation, messageId);
		}
	}
}
