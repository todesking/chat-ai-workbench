import type { AppEvent, GenerationEvent } from "@caw/shared";
import type { AppEventPublisher } from "../app-event-bus.ts";
import type { Db } from "../db/database.ts";
import type { Generation, Message } from "../db/schema.ts";
import { errorMessage } from "../error-message.ts";
import { toEventIterator } from "../event-iterator.ts";
import { streamLlm as defaultStreamLlm } from "../llm/adapter.ts";
import type { LlmAdapterOptions } from "../llm/types.ts";
import { consoleLogger, type Logger } from "../logger.ts";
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
import { GenerationExecution } from "./execution.ts";
import { GenerationOutput } from "./output.ts";
import { type GenerationPlan, replyPlan } from "./plan.ts";
import { type PostMessagesInput, prepareMessages } from "./prepare.ts";
import { withProjectDocumentTools } from "./project-context.ts";
import { GenerationRecorder } from "./recorder.ts";
import { TitleGenerations } from "./title.ts";
import type {
	ExecutionEnvironment,
	GenerationConfigSource,
	GenerationProviderSource,
	Outcome,
	StreamLlmFunction,
} from "./types.ts";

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

function conversationEvent(id: string): AppEvent {
	return { type: "conversation", id, detail: true };
}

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
			start: (generation, plan) => this.#start(generation, null, plan),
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
		this.#start(generation, assistant.id, replyPlan(generation.settings));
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

	// Aborts the running generations of the conversations, waits for them to be
	// finalized and calls `action`. `conversationIds` is read again after each
	// wait, as generations may have started meanwhile; when it throws, nothing
	// more is aborted and `action` is not called.
	async stopConversations<T>(
		conversationIds: () => readonly string[],
		action: () => T,
	): Promise<T> {
		for (;;) {
			const ids = new Set(conversationIds());
			const jobs = [...this.#jobs.values()].filter((job) =>
				ids.has(job.conversationId),
			);
			// No await between this check and the action: no generation of the
			// conversations can start in between.
			if (jobs.length === 0) return action();
			for (const job of jobs) job.controller.abort();
			await Promise.all(jobs.map((job) => job.done));
		}
	}

	// Drops the event buffers of deleted generations.
	forget(generationIds: readonly string[]): void {
		this.#events.forget(generationIds);
	}

	// Calls `action` while no generation runs: at once when none does, else
	// after they have ended. Not called when the runner is closing by then.
	async whenIdle(action: () => void): Promise<void> {
		while (this.#jobs.size > 0) await this.idle();
		if (!this.#closing) action();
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
		plan: GenerationPlan,
	): Promise<void> {
		const buffer = this.#events.open(generation, messageId);
		const controller = new AbortController();
		const job: Job = {
			conversationId: generation.conversationId,
			controller,
			done: Promise.resolve(),
		};
		this.#jobs.set(generation.id, job);
		job.done = this.#run(generation, messageId, plan, buffer, controller.signal)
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
		this.#appEvents?.publish(conversationEvent(id));
	}

	async #run(
		generation: Generation,
		messageId: string | null,
		plan: GenerationPlan,
		buffer: GenerationEventBuffer,
		signal: AbortSignal,
	): Promise<void> {
		const recorder = new GenerationRecorder({
			db: this.#db,
			generation,
			messageId,
			plan,
			now: this.#now,
			logger: this.#logger,
		});
		const output = new GenerationOutput(recorder, buffer);
		const execution = new GenerationExecution(this.#env, generation, plan, {
			output,
			recorder,
			signal,
		});
		const stopFlushing = recorder.flushPeriodically(
			output,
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
		const event = recorder.finalize(output, outcome);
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
