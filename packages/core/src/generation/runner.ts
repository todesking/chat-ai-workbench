import { eq } from "drizzle-orm";
import { isAuthenticationKeyError } from "../config/api-key.ts";
import type { ConfigStore } from "../config/store.ts";
import { getBlob, putBlob } from "../db/blobs.ts";
import { getConversation, updateConversation } from "../db/conversations.ts";
import type { Db } from "../db/database.ts";
import { RepositoryError } from "../db/errors.ts";
import {
	createGeneration,
	getGeneration,
	saveGenerationRaw,
	updateGeneration,
} from "../db/generations.ts";
import type {
	ContentPart,
	GenerationStep,
	GenerationUsage,
	MessageContent,
	MessageRole,
	ProviderSnapshot,
	ReasoningPart,
	TextPart,
	ToolCallPart,
	ToolResultPart,
	ToolRun,
} from "../db/json.ts";
import {
	addMessage,
	getMessage,
	getPathToRoot,
	updateStreamingMessage,
} from "../db/messages.ts";
import { type Generation, type Message, messages } from "../db/schema.ts";
import { getToolCache, putToolCache } from "../db/tool-cache.ts";
import { streamLlm as defaultStreamLlm } from "../llm/adapter.ts";
import { LlmConfigError } from "../llm/errors.ts";
import { resolveProvider } from "../llm/providers.ts";
import type {
	LlmAdapterOptions,
	LlmMessage,
	LlmRawData,
	LlmRequest,
	LlmStream,
	LoadBlob,
	LoadFile,
} from "../llm/types.ts";
import { consoleLogger, type Logger } from "../logger.ts";
import type { JsonObject, JsonValue } from "../settings.ts";
import { resolveGenerationSettings } from "../settings-resolution.ts";
import { defaultToolRegistry } from "../tools/builtin.ts";
import type { ToolRegistry } from "../tools/registry.ts";
import type {
	ToolExecutionContext,
	ToolFetch,
	ToolResult,
} from "../tools/types.ts";
import { defaultToolFetch } from "../tools/web-fetch/guarded-fetch.ts";
import {
	GenerationRequestError,
	parseGenerationError,
	SAVE_FAILED_ERROR_CODE,
	serializeGenerationError,
} from "./errors.ts";
import {
	type GenerationErrorInfo,
	type GenerationEvent,
	GenerationEventBuffer,
	type GenerationEventData,
	type GenerationEventObserver,
	toEventIterator,
} from "./events.ts";
import { INTERRUPTED_ERROR_CODE } from "./recovery.ts";
import {
	normalizeTitle,
	TITLE_REQUEST,
	titleGenerationSettings,
} from "./title.ts";

export type GenerationConfigSource = Pick<
	ConfigStore,
	"getConfig" | "resolveApiKey" | "invalidateApiKey"
>;

export type StreamLlmFunction = (request: LlmRequest) => LlmStream;

export const DEFAULT_FLUSH_INTERVAL_MS = 1000;
export const DEFAULT_EVENT_RETENTION_MS = 60_000;
export const DEFAULT_MAX_STEPS = 8;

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

type StreamedPart = TextPart | ReasoningPart;

type Outcome =
	| { status: "complete" }
	| { status: "aborted" }
	| { status: "error"; error: GenerationErrorInfo };

type Step = {
	record: GenerationStep;
	stream: LlmStream | undefined;
	// The number of response chunks last saved to generation_raw (-1: none).
	savedChunks: number;
	// The stream has ended and its raw data has been saved.
	rawFinal: boolean;
	// The position of the step's first part in the reply.
	firstPart: number;
};

type Job = {
	generation: Generation;
	messageId: string | null;
	buffer: GenerationEventBuffer;
	controller: AbortController;
	parts: ContentPart[];
	steps: Step[];
	// Changes not yet written by the periodic flush.
	contentDirty: boolean;
	stepsDirty: boolean;
	done: Promise<void>;
};

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

// Numeric fields are summed; `raw` and other non-numeric values are left
// to the step records.
export function sumUsage(
	usages: readonly (GenerationUsage | undefined)[],
): GenerationUsage | null {
	let total: Record<string, number> | null = null;
	for (const usage of usages) {
		if (usage === undefined) continue;
		total ??= {};
		for (const [key, value] of Object.entries(usage)) {
			if (key === "raw" || typeof value !== "number") continue;
			total[key] = (total[key] ?? 0) + value;
		}
	}
	return total;
}

function abortPromise(signal: AbortSignal): Promise<void> {
	return new Promise((resolve) => {
		if (signal.aborted) resolve();
		else signal.addEventListener("abort", () => resolve(), { once: true });
	});
}

function providerSnapshot(
	config: ReturnType<GenerationConfigSource["getConfig"]>,
	providerName: string,
): ProviderSnapshot {
	const provider = config.providers[providerName];
	if (provider === undefined) {
		throw new GenerationRequestError(
			"provider_not_found",
			`Provider ${providerName} not found`,
		);
	}
	return {
		type: provider.type,
		...(provider.baseURL === undefined ? {} : { baseURL: provider.baseURL }),
	};
}

export class GenerationRunner {
	readonly #db: Db;
	readonly #config: GenerationConfigSource;
	readonly #streamLlm: StreamLlmFunction;
	readonly #now: () => number;
	readonly #flushIntervalMs: number;
	readonly #retentionMs: number;
	readonly #logger: Logger;
	readonly #jobs = new Map<string, Job>();
	readonly #buffers = new Map<string, GenerationEventBuffer>();
	readonly #retentionTimers = new Map<string, ReturnType<typeof setTimeout>>();
	readonly #loadFile: LoadFile;
	readonly #loadBlob: LoadBlob;
	readonly #tools: ToolRegistry;
	readonly #toolFetch: ToolFetch;
	readonly #titleConversations = new Set<string>();
	#closing = false;

	constructor(options: GenerationRunnerOptions) {
		this.#db = options.db;
		this.#config = options.config;
		const adapterOptions = options.adapterOptions;
		this.#streamLlm =
			options.streamLlm ??
			((request) => defaultStreamLlm(request, adapterOptions));
		this.#now = options.now ?? Date.now;
		this.#flushIntervalMs =
			options.flushIntervalMs ?? DEFAULT_FLUSH_INTERVAL_MS;
		this.#retentionMs = options.eventRetentionMs ?? DEFAULT_EVENT_RETENTION_MS;
		this.#logger = options.logger ?? consoleLogger;
		this.#tools = options.tools ?? defaultToolRegistry;
		this.#toolFetch = options.toolFetch ?? defaultToolFetch;
		this.#loadBlob = (hash) => {
			const blob = getBlob(this.#db, hash);
			if (blob === undefined) {
				throw new LlmConfigError(`Blob ${hash} not found`);
			}
			return new Uint8Array(blob.data);
		};
		this.#loadFile = (part) => this.#loadBlob(part.blobHash);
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
		const db = this.#db;
		const now = this.#now();
		const config = this.#config.getConfig();
		const { conversationId } = input;
		const result = db.transaction(() => {
			const conversation = getConversation(db, conversationId);
			if (conversation === undefined) {
				throw new RepositoryError(
					"not_found",
					`conversation ${conversationId} not found`,
				);
			}
			const parentId =
				input.parentId === undefined
					? conversation.activeLeafId
					: input.parentId;
			const parent = parentId === null ? undefined : getMessage(db, parentId);
			if (parent?.status === "streaming") {
				throw new GenerationRequestError(
					"parent_streaming",
					`Message ${parent.id} is still being generated`,
				);
			}
			const created: Message[] = [];
			const message =
				input.message === undefined
					? undefined
					: addMessage(db, {
							conversationId,
							parentId,
							role: input.message.role,
							content: input.message.content,
							now,
						});
			if (message !== undefined) created.push(message);
			if (input.generate === undefined) {
				if (message !== undefined) {
					updateConversation(db, conversationId, { activeLeafId: message.id });
				}
				return { messages: created, generation: undefined };
			}

			const previous =
				message ?? (parentId === null ? undefined : getMessage(db, parentId));
			if (
				parentId !== null &&
				(previous === undefined || previous.conversationId !== conversationId)
			) {
				throw new RepositoryError(
					"invalid_reference",
					`parent ${parentId} does not belong to conversation ${conversationId}`,
				);
			}
			if (previous?.role !== "user") {
				throw new GenerationRequestError(
					"invalid_generation_position",
					previous === undefined
						? "Cannot generate at the root: the generation must follow a user message"
						: `Cannot generate after ${previous.role} message ${previous.id}: the generation must follow a user message`,
				);
			}
			const settings = resolveGenerationSettings(
				{ db, config },
				conversationId,
				previous.id,
				input.generate.settings,
			);
			const generation = createGeneration(db, {
				conversationId,
				purpose: "reply",
				settings,
				providerSnapshot: providerSnapshot(config, settings.provider),
				inputMessageIds: getPathToRoot(db, previous.id).map((m) => m.id),
				now,
			});
			const assistant = addMessage(db, {
				conversationId,
				parentId: previous.id,
				role: "assistant",
				content: [],
				status: "streaming",
				generationId: generation.id,
				now,
			});
			created.push(assistant);
			updateConversation(db, conversationId, { activeLeafId: assistant.id });
			return { messages: created, generation: { generation, assistant } };
		});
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
		const buffer = this.#buffers.get(generationId);
		if (buffer !== undefined) return buffer.subscribe(observer, after);
		const generation = getGeneration(this.#db, generationId);
		if (generation === undefined) {
			throw new RepositoryError(
				"not_found",
				`generation ${generationId} not found`,
			);
		}
		observer.onEvent({ ...this.#finalStateEvent(generation), seq: 0 });
		observer.onEnd();
		return () => {};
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
		for (const timer of this.#retentionTimers.values()) clearTimeout(timer);
		this.#retentionTimers.clear();
		this.#buffers.clear();
	}

	#finalStateEvent(generation: Generation): GenerationEventData {
		const message = this.#db
			.select()
			.from(messages)
			.where(eq(messages.generationId, generation.id))
			.get();
		const content = message?.content ?? null;
		switch (generation.status) {
			case "complete":
				return {
					type: "finished",
					finishReason: generation.finishReason,
					usage: generation.usage,
					content,
				};
			case "aborted":
				return { type: "aborted", content };
			case "error":
				return {
					type: "error",
					error: parseGenerationError(generation.error) ?? {
						code: "unknown",
						message: "Generation failed",
					},
					content,
				};
			case "running":
				return {
					type: "error",
					error: {
						code: INTERRUPTED_ERROR_CODE,
						message: "The generation is not running in this server",
					},
					content,
				};
		}
	}

	#start(generation: Generation, messageId: string | null): Job {
		const buffer = new GenerationEventBuffer();
		this.#buffers.set(generation.id, buffer);
		buffer.push({
			type: "started",
			generationId: generation.id,
			conversationId: generation.conversationId,
			purpose: generation.purpose,
			messageId,
		});
		const job: Job = {
			generation,
			messageId,
			buffer,
			controller: new AbortController(),
			parts: [],
			steps: [],
			contentDirty: false,
			stepsDirty: false,
			done: Promise.resolve(),
		};
		this.#jobs.set(generation.id, job);
		job.done = this.#run(job)
			.catch((error: unknown) => {
				this.#logger.warn(
					`Generation ${generation.id} failed unexpectedly: ${errorMessage(error)}`,
				);
			})
			.finally(() => {
				this.#jobs.delete(generation.id);
				const timer = setTimeout(() => {
					this.#retentionTimers.delete(generation.id);
					this.#buffers.delete(generation.id);
				}, this.#retentionMs);
				timer.unref?.();
				this.#retentionTimers.set(generation.id, timer);
			});
		return job;
	}

	async #run(job: Job): Promise<void> {
		const flush = () => {
			try {
				this.#flush(job);
			} catch (error) {
				this.#logger.warn(
					`Failed to save progress of generation ${job.generation.id}: ${errorMessage(error)}`,
				);
			}
		};
		const timer = setInterval(flush, this.#flushIntervalMs);
		timer.unref?.();
		let outcome: Outcome;
		try {
			outcome = await this.#execute(job);
		} catch (error) {
			outcome = {
				status: "error",
				error: { code: "internal_error", message: errorMessage(error) },
			};
		} finally {
			clearInterval(timer);
		}
		if (
			outcome.status === "error" &&
			outcome.error.code === "authentication_failed"
		) {
			// A key from a command may have expired; the next generation runs
			// the command again.
			try {
				this.#config.invalidateApiKey(job.generation.provider);
			} catch (error) {
				this.#logger.warn(
					`Failed to invalidate the API key of provider ${job.generation.provider}: ${errorMessage(error)}`,
				);
			}
		}
		this.#finalize(job, outcome);
	}

	// Writes the partial content, the step records and the raw data of the
	// running step.
	#flush(job: Job): void {
		if (job.contentDirty && job.messageId !== null) {
			updateStreamingMessage(this.#db, job.messageId, { content: job.parts });
			job.contentDirty = false;
		}
		job.steps.forEach((step, index) => {
			if (step.rawFinal || step.stream === undefined) return;
			const raw = step.stream.raw();
			if (raw.attempts.length !== step.record.attempts.length) {
				job.stepsDirty = true;
			}
			step.record.attempts = raw.attempts;
			if (
				raw.requestBody !== undefined &&
				raw.responseChunks.length !== step.savedChunks
			) {
				saveGenerationRaw(this.#db, job.generation.id, {
					step: index,
					requestBody: raw.requestBody,
					responseChunks: raw.responseChunks,
				});
				step.savedChunks = raw.responseChunks.length;
			}
		});
		if (job.stepsDirty) {
			updateGeneration(this.#db, job.generation.id, {
				steps: job.steps.map((step) => step.record),
			});
			job.stepsDirty = false;
		}
	}

	// Records the final attempts of a step followed by another and saves its
	// raw data (the last step is saved by #finalize).
	#closeStep(job: Job, index: number): void {
		const step = job.steps[index];
		if (step?.stream === undefined || step.rawFinal) return;
		const raw = step.stream.raw();
		step.record.attempts = raw.attempts;
		job.stepsDirty = true;
		if (raw.requestBody === undefined) {
			step.rawFinal = true;
			return;
		}
		try {
			saveGenerationRaw(this.#db, job.generation.id, {
				step: index,
				requestBody: raw.requestBody,
				responseChunks: raw.responseChunks,
			});
			step.savedChunks = raw.responseChunks.length;
			step.rawFinal = true;
		} catch (error) {
			this.#logger.warn(
				`Failed to save the raw data of generation ${job.generation.id} step ${index}: ${errorMessage(error)}`,
			);
		}
	}

	async #execute(job: Job): Promise<Outcome> {
		const { generation, controller } = job;
		const signal = controller.signal;
		// Title generations never use tools, whatever their settings.
		const toolSettings =
			generation.purpose === "title" ? undefined : generation.settings.tools;
		const issues = this.#tools.validateSettings(toolSettings);
		if (issues.length > 0) {
			return {
				status: "error",
				error: {
					code: "invalid_settings",
					message: `Invalid generation settings: ${issues
						.map((issue) => `${issue.path.join(".")}: ${issue.message}`)
						.join("; ")}`,
					details: {
						issues: issues.map((issue) => ({
							path: issue.path,
							message: issue.message,
						})),
					},
				},
			};
		}
		let provider: LlmRequest["provider"];
		try {
			provider = await resolveProvider(this.#config, generation.provider);
		} catch (error) {
			if (signal.aborted) return { status: "aborted" };
			return {
				status: "error",
				error: {
					// e.g. a chatgpt provider that is not signed in.
					code: isAuthenticationKeyError(error)
						? "authentication_failed"
						: "invalid_config",
					message: errorMessage(error),
				},
			};
		}
		const tools = this.#tools.llmTools(toolSettings);
		const maxSteps = generation.settings.maxSteps ?? DEFAULT_MAX_STEPS;
		const input = this.#inputMessages(generation);
		for (let index = 0; ; index++) {
			if (signal.aborted) return { status: "aborted" };
			const last = index >= maxSteps - 1;
			const outcome = await this.#runStep(job, index, {
				provider,
				settings: generation.settings,
				messages:
					job.parts.length === 0
						? input
						: [
								...input,
								{ role: "assistant", content: structuredClone(job.parts) },
							],
				signal,
				loadFile: this.#loadFile,
				loadBlob: this.#loadBlob,
				...(tools.length === 0
					? {}
					: { tools, toolChoice: last ? "none" : "auto" }),
			});
			if (outcome !== undefined) return outcome;
			const step = job.steps[index];
			if (step === undefined) throw new Error(`Step ${index} is missing`);
			const calls = job.parts
				.slice(step.firstPart)
				.filter((part) => part.type === "tool-call");
			// Calls are not run without tools, nor after the last step (where
			// they would get no reply); unanswered calls are not sent back.
			if (calls.length === 0 || tools.length === 0 || last) {
				step.record.finishedAt = this.#now();
				job.stepsDirty = true;
				return { status: "complete" };
			}
			this.#closeStep(job, index);
			const results = await this.#runTools(job, step, calls, toolSettings);
			if (results === undefined) return { status: "aborted" };
			calls.forEach((call, i) => {
				const result = results[i];
				if (result === undefined) return;
				const part: ToolResultPart = {
					type: "tool-result",
					toolCallId: call.toolCallId,
					toolName: call.toolName,
					isError: result.isError ?? false,
					output: result.output,
					...(result.body === undefined ? {} : { body: result.body }),
					...(result.raw === undefined ? {} : { raw: result.raw }),
				};
				this.#addPart(job, part);
			});
			step.record.finishedAt = this.#now();
			job.stepsDirty = true;
		}
	}

	#addPart(job: Job, part: ToolCallPart | ToolResultPart): void {
		const index = job.parts.length;
		job.parts.push(part);
		job.contentDirty = true;
		job.buffer.push({ type: "part", index, part: structuredClone(part) });
	}

	// Streams one LLM call into the reply. Returns the outcome when the
	// generation ends here (abort or error), undefined when the step finished.
	async #runStep(
		job: Job,
		index: number,
		request: LlmRequest,
	): Promise<Outcome | undefined> {
		const step: Step = {
			record: { startedAt: this.#now(), attempts: [], toolRuns: [] },
			stream: undefined,
			savedChunks: -1,
			rawFinal: false,
			firstPart: job.parts.length,
		};
		job.steps.push(step);
		job.stepsDirty = true;
		const push = (event: GenerationEventData) => job.buffer.push(event);
		if (request.tools !== undefined) push({ type: "step-start", step: index });
		const stream = this.#streamLlm(request);
		step.stream = stream;
		const totalUsage = () =>
			sumUsage(job.steps.map((s) => s.record.usage)) ?? {};
		// Adapter part indices start at 0 in each step.
		const positions = new Map<number, number>();
		const streamed = (adapterIndex: number) => {
			const position = positions.get(adapterIndex);
			const part = position === undefined ? undefined : job.parts[position];
			return position === undefined ||
				(part?.type !== "text" && part?.type !== "reasoning")
				? undefined
				: { position, part };
		};
		for await (const event of stream) {
			switch (event.type) {
				case "part-start": {
					const part: StreamedPart = { type: event.partType, text: "" };
					const position = job.parts.length;
					positions.set(event.index, position);
					job.parts.push(part);
					job.contentDirty = true;
					push({ ...event, index: position });
					break;
				}
				case "delta": {
					const target = streamed(event.index);
					if (target === undefined) break;
					target.part.text += event.text;
					job.contentDirty = true;
					push({ ...event, index: target.position });
					break;
				}
				case "part-end": {
					const target = streamed(event.index);
					if (target === undefined) break;
					if (target.part.type === "reasoning" && event.providerMetadata) {
						target.part.providerMetadata = event.providerMetadata;
						job.contentDirty = true;
					}
					push({ ...event, index: target.position });
					break;
				}
				case "tool-call": {
					const { toolCallId, toolName, input, providerMetadata } = event;
					positions.set(event.index, job.parts.length);
					this.#addPart(job, {
						type: "tool-call",
						toolCallId,
						toolName,
						input,
						...(providerMetadata === undefined ? {} : { providerMetadata }),
					});
					break;
				}
				case "usage":
					step.record.usage = event.usage;
					job.stepsDirty = true;
					push({ type: "usage", usage: totalUsage() });
					break;
				case "retrying":
					push(event);
					break;
				case "finish":
					step.record.finishReason = event.finishReason;
					job.stepsDirty = true;
					break;
				case "error": {
					if (event.code === "aborted") return { status: "aborted" };
					const { code, message, status, details } = event;
					return {
						status: "error",
						error: {
							code,
							message,
							...(status === undefined ? {} : { status }),
							...(details === undefined ? {} : { details }),
						},
					};
				}
			}
		}
		if (step.record.finishReason !== undefined) return undefined;
		if (job.controller.signal.aborted) return { status: "aborted" };
		return {
			status: "error",
			error: {
				code: "stream_error",
				message: "The response ended without finishing",
			},
		};
	}

	// Runs the calls of a step in parallel. Returns the results in the order
	// of the calls, or undefined when the generation was aborted meanwhile.
	async #runTools(
		job: Job,
		step: Step,
		calls: ToolCallPart[],
		toolSettings: Record<string, JsonObject> | undefined,
	): Promise<ToolResult[] | undefined> {
		const signal = job.controller.signal;
		const ctx: ToolExecutionContext = {
			signal,
			saveBlob: (data, mediaType) => putBlob(this.#db, { data, mediaType }),
			readBlob: (hash) => {
				const blob = getBlob(this.#db, hash);
				return blob === undefined
					? undefined
					: { data: blob.data, mediaType: blob.mediaType };
			},
			fetch: this.#toolFetch,
			now: () => new Date(this.#now()),
			cache: {
				get: (tool, key) => getToolCache(this.#db, tool, key),
				set: (tool, key, value) =>
					putToolCache(this.#db, tool, key, value, this.#now()),
			},
		};
		const running = Promise.all(
			calls.map(async (call) => {
				const run: ToolRun = {
					toolCallId: call.toolCallId,
					toolName: call.toolName,
					startedAt: this.#now(),
				};
				step.record.toolRuns.push(run);
				job.stepsDirty = true;
				const result = await this.#tools.execute(
					{ toolName: call.toolName, input: call.input },
					toolSettings,
					ctx,
				);
				run.finishedAt = this.#now();
				run.isError = result.isError ?? false;
				job.stepsDirty = true;
				return result;
			}),
		);
		// Tools that ignore the signal must not keep the generation running.
		running.catch(() => {});
		try {
			const results = await Promise.race([
				running,
				abortPromise(signal).then(() => undefined),
			]);
			return signal.aborted ? undefined : results;
		} catch (error) {
			if (signal.aborted) return undefined;
			throw error;
		}
	}

	#inputMessages(generation: Generation): LlmMessage[] {
		const path = generation.inputMessageIds.flatMap((id) => {
			const message = getMessage(this.#db, id);
			return message === undefined ? [] : [message];
		});
		const isTitle = generation.purpose === "title";
		// Earlier reasoning and tool calls do not help to name the conversation
		// and only cost input tokens. Empty messages (e.g. aborted before any
		// output) are rejected by some providers.
		const input: LlmMessage[] = path
			.map((m) => ({
				role: m.role,
				content: isTitle
					? m.content.filter(
							(part) => part.type === "text" || part.type === "file",
						)
					: m.content,
			}))
			.filter((m) => m.content.length > 0);
		if (isTitle) {
			input.push({
				role: "user",
				content: [{ type: "text", text: TITLE_REQUEST }],
			});
		}
		return input;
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
			const now = this.#now();
			const generation = createGeneration(this.#db, {
				conversationId,
				purpose: "title",
				settings,
				providerSnapshot: providerSnapshot(config, settings.provider),
				inputMessageIds: getPathToRoot(this.#db, assistantMessageId).map(
					(m) => m.id,
				),
				now,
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

	#saveTitle(conversationId: string, parts: ContentPart[]): void {
		const title = normalizeTitle(
			parts
				.flatMap((part) => (part.type === "text" ? [part.text] : []))
				.join(""),
		);
		if (title === null) return;
		const conversation = getConversation(this.#db, conversationId);
		// The user may have named the conversation in the meantime.
		if (conversation?.title !== null) return;
		updateConversation(this.#db, conversationId, { title });
	}

	#finalize(job: Job, outcome: Outcome): void {
		const { generation, messageId } = job;
		const content: MessageContent = structuredClone(job.parts);
		const now = this.#now();
		const pendingRaw: { step: number; requestBody: string; raw: LlmRawData }[] =
			[];
		job.steps.forEach((step, index) => {
			step.record.finishedAt ??= now;
			if (step.rawFinal || step.stream === undefined) return;
			const raw = step.stream.raw();
			step.record.attempts = raw.attempts;
			if (raw.requestBody !== undefined) {
				pendingRaw.push({ step: index, requestBody: raw.requestBody, raw });
			}
		});
		const steps = job.steps.map((step) => step.record);
		try {
			this.#db.transaction(() => {
				if (messageId !== null) {
					updateStreamingMessage(this.#db, messageId, {
						content,
						status: outcome.status,
					});
				}
				updateGeneration(this.#db, generation.id, {
					status: outcome.status,
					usage: sumUsage(steps.map((step) => step.usage)),
					finishReason: steps.at(-1)?.finishReason ?? null,
					error:
						outcome.status === "error"
							? serializeGenerationError(outcome.error)
							: null,
					attempts: steps.flatMap((step) => step.attempts),
					finishedAt: now,
					// Kept whatever the purpose, so that the generation record alone
					// holds the output (title generations store it unnormalized).
					output: content,
					steps,
				});
				for (const { step, requestBody, raw } of pendingRaw) {
					saveGenerationRaw(this.#db, generation.id, {
						step,
						requestBody,
						responseChunks: raw.responseChunks,
					});
				}
				if (generation.purpose === "title" && outcome.status === "complete") {
					this.#saveTitle(generation.conversationId, job.parts);
				}
			});
		} catch (error) {
			this.#logger.warn(
				`Failed to save the result of generation ${generation.id}: ${errorMessage(error)}`,
			);
			this.#finalizeSaveFailure(job, error);
			return;
		}
		const finalContent = messageId === null ? null : content;
		switch (outcome.status) {
			case "complete":
				job.buffer.push({
					type: "finished",
					finishReason: steps.at(-1)?.finishReason ?? null,
					usage: sumUsage(steps.map((step) => step.usage)),
					content: finalContent,
				});
				if (generation.purpose === "reply" && messageId !== null) {
					this.#maybeStartTitleGeneration(generation, messageId);
				}
				break;
			case "aborted":
				job.buffer.push({ type: "aborted", content: finalContent });
				break;
			case "error":
				job.buffer.push({
					type: "error",
					error: outcome.error,
					content: finalContent,
				});
				break;
		}
	}

	// Stores only the error status, so that the event matches what the
	// database holds. If even that fails, recovery at the next startup marks
	// the rows as interrupted.
	#finalizeSaveFailure(job: Job, cause: unknown): void {
		const { generation, messageId } = job;
		const error: GenerationErrorInfo = {
			code: SAVE_FAILED_ERROR_CODE,
			message: `Failed to save the result of the generation: ${errorMessage(cause)}`,
		};
		let content: MessageContent | null = null;
		try {
			content = this.#db.transaction(() => {
				const message =
					messageId === null
						? undefined
						: updateStreamingMessage(this.#db, messageId, { status: "error" });
				updateGeneration(this.#db, generation.id, {
					status: "error",
					error: serializeGenerationError(error),
					finishedAt: this.#now(),
				});
				return message?.content ?? null;
			});
		} catch (minimalError) {
			this.#logger.warn(
				`Failed to save the error status of generation ${generation.id}: ${errorMessage(minimalError)}`,
			);
		}
		job.buffer.push({ type: "error", error, content });
	}
}
