import type { ConfigStore } from "../config/store.ts";
import { getConversation } from "../db/conversations.ts";
import type { Db } from "../db/database.ts";
import type { Generation, Message } from "../db/schema.ts";
import { errorMessage } from "../error-message.ts";
import { streamLlm as defaultStreamLlm } from "../llm/adapter.ts";
import type { LlmAdapterOptions, LlmRequest, LlmStream } from "../llm/types.ts";
import { consoleLogger, type Logger } from "../logger.ts";
import type { JsonValue } from "../settings.ts";
import type { GenerationEvent } from "../shared/generation-events.ts";
import type { MessageContent, MessageRole } from "../shared/json.ts";
import { defaultToolRegistry } from "../tools/builtin.ts";
import type { ToolRegistry } from "../tools/registry.ts";
import type { ToolFetch } from "../tools/types.ts";
import { defaultToolFetch } from "../tools/web-fetch/guarded-fetch.ts";
import { GenerationRequestError } from "./errors.ts";
import { GenerationEventHub } from "./event-hub.ts";
import {
	type GenerationEventBuffer,
	type GenerationEventObserver,
	toEventIterator,
} from "./events.ts";
import {
	type ExecutionEnvironment,
	GenerationExecution,
	type Outcome,
} from "./execution.ts";
import { createGenerationRecord, prepareMessages } from "./prepare.ts";
import { GenerationRecorder } from "./recorder.ts";
import { titleGenerationSettings } from "./title.ts";

export type GenerationConfigSource = Pick<
	ConfigStore,
	"getConfig" | "resolveApiKey" | "invalidateApiKey"
>;

export type StreamLlmFunction = (request: LlmRequest) => LlmStream;

export const DEFAULT_FLUSH_INTERVAL_MS = 1000;
export const DEFAULT_EVENT_RETENTION_MS = 60_000;

export type GenerationRunnerOptions = {
	db: Db;
	config: GenerationConfigSource;
	// Defaults to the AI SDK adapter with `adapterOptions`.
	streamLlm?: StreamLlmFunction;
	adapterOptions?: LlmAdapterOptions;
	// The tools generations may enable (defaults to defaultToolRegistry).
	tools?: ToolRegistry;
	// The fetch given to tools (defaults to defaultToolFetch).
	toolFetch?: ToolFetch;
	now?: () => number;
	flushIntervalMs?: number;
	// How long the events of a finished generation stay available.
	eventRetentionMs?: number;
	logger?: Logger;
};

export type PostMessagesInput = {
	conversationId: string;
	// undefined: the conversation's active leaf; null: a new root.
	parentId?: string | null;
	message?: { role: MessageRole; content: MessageContent };
	// `settings` is a JSON Merge Patch applied to the effective settings.
	generate?: { settings?: JsonValue };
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
	controller: AbortController;
	done: Promise<void>;
};

export { DEFAULT_MAX_STEPS } from "./execution.ts";
export { sumUsage } from "./recorder.ts";

export class GenerationRunner {
	readonly #db: Db;
	readonly #config: GenerationConfigSource;
	readonly #env: ExecutionEnvironment;
	readonly #now: () => number;
	readonly #flushIntervalMs: number;
	readonly #logger: Logger;
	readonly #jobs = new Map<string, Job>();
	readonly #events: GenerationEventHub;
	readonly #tools: ToolRegistry;
	readonly #titleConversations = new Set<string>();
	#closing = false;

	constructor(options: GenerationRunnerOptions) {
		this.#db = options.db;
		this.#config = options.config;
		const adapterOptions = options.adapterOptions;
		this.#now = options.now ?? Date.now;
		this.#flushIntervalMs =
			options.flushIntervalMs ?? DEFAULT_FLUSH_INTERVAL_MS;
		this.#events = new GenerationEventHub(
			this.#db,
			options.eventRetentionMs ?? DEFAULT_EVENT_RETENTION_MS,
		);
		this.#logger = options.logger ?? consoleLogger;
		this.#tools = options.tools ?? defaultToolRegistry;
		this.#env = {
			db: this.#db,
			config: this.#config,
			streamLlm:
				options.streamLlm ??
				((request) => defaultStreamLlm(request, adapterOptions)),
			tools: this.#tools,
			toolFetch: options.toolFetch ?? defaultToolFetch,
			now: this.#now,
		};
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
		if (result.generation === undefined) return { messages: result.messages };
		const { generation, assistant } = result.generation;
		this.#start(generation, assistant.id);
		return {
			messages: result.messages,
			generation: { id: generation.id, assistantMessageId: assistant.id },
		};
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

	#start(generation: Generation, messageId: string | null): Job {
		const buffer = this.#events.open(generation, messageId);
		const controller = new AbortController();
		const job: Job = { controller, done: Promise.resolve() };
		this.#jobs.set(generation.id, job);
		job.done = this.#run(generation, messageId, buffer, controller.signal)
			.catch((error: unknown) => {
				this.#logger.warn(
					`Generation ${generation.id} failed unexpectedly: ${errorMessage(error)}`,
				);
			})
			.finally(() => {
				this.#jobs.delete(generation.id);
				this.#events.release(generation.id);
			});
		return job;
	}

	async #run(
		generation: Generation,
		messageId: string | null,
		buffer: GenerationEventBuffer,
		signal: AbortSignal,
	): Promise<void> {
		const recorder = new GenerationRecorder({
			db: this.#db,
			generation,
			messageId,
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
				this.#config.invalidateApiKey(generation.provider);
			} catch (error) {
				this.#logger.warn(
					`Failed to invalidate the API key of provider ${generation.provider}: ${errorMessage(error)}`,
				);
			}
		}
		const event = recorder.finalize(execution, outcome);
		buffer.push(event);
		if (
			event.type === "finished" &&
			generation.purpose === "reply" &&
			messageId !== null
		) {
			this.#maybeStartTitleGeneration(generation, messageId);
		}
	}

	// Starts a title generation after the first successful reply of an
	// untitled conversation. Failures here never affect the reply.
	#maybeStartTitleGeneration(reply: Generation, assistantMessageId: string) {
		if (this.#closing) return;
		const { conversationId } = reply;
		if (this.#titleConversations.has(conversationId)) return;
		try {
			const conversation = getConversation(this.#db, conversationId);
			if (conversation === undefined || conversation.title !== null) return;
			const config = this.#config.getConfig();
			const settings = titleGenerationSettings(reply.settings, config);
			const generation = createGenerationRecord(this.#db, config, {
				conversationId,
				purpose: "title",
				settings,
				lastMessageId: assistantMessageId,
				now: this.#now(),
			});
			this.#titleConversations.add(conversationId);
			this.#start(generation, null).done.finally(() => {
				this.#titleConversations.delete(conversationId);
			});
		} catch (error) {
			this.#logger.warn(
				`Failed to start title generation for conversation ${conversationId}: ${errorMessage(error)}`,
			);
		}
	}
}
