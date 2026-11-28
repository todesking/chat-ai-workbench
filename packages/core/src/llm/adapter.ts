import {
	isStepCount,
	jsonSchema,
	type LanguageModelUsage,
	streamText,
	type ToolSet,
	tool,
} from "ai";
import {
	type GenerationSettings,
	type JsonValue,
	JsonValueSchema,
} from "../settings.ts";
import {
	type GenerationUsage,
	type ProviderMetadata,
	ProviderMetadataSchema,
} from "../shared/json.ts";
import { normalizeError } from "./errors.ts";
import { toModelMessages } from "./messages.ts";
import { createLanguageModel } from "./providers.ts";
import { RecordingFetch } from "./recording-fetch.ts";
import type {
	LlmAdapterOptions,
	LlmEvent,
	LlmPartType,
	LlmRequest,
	LlmStream,
	LlmTool,
} from "./types.ts";

class EventQueue<T> {
	readonly #items: T[] = [];
	#closed = false;
	#wake: (() => void) | undefined;

	push(item: T): void {
		if (this.#closed) return;
		this.#items.push(item);
		this.#notify();
	}

	close(): void {
		this.#closed = true;
		this.#notify();
	}

	#notify(): void {
		const wake = this.#wake;
		this.#wake = undefined;
		wake?.();
	}

	async *drain(): AsyncGenerator<T> {
		while (true) {
			const item = this.#items.shift();
			if (item !== undefined) {
				yield item;
				continue;
			}
			if (this.#closed) return;
			await new Promise<void>((resolve) => {
				this.#wake = resolve;
			});
		}
	}
}

function toProviderMetadata(value: unknown): ProviderMetadata | undefined {
	if (value === undefined || value === null) return undefined;
	const result = ProviderMetadataSchema.safeParse(
		JSON.parse(JSON.stringify(value)),
	);
	if (!result.success || Object.keys(result.data).length === 0) {
		return undefined;
	}
	return result.data;
}

function mergeProviderMetadata(
	base: ProviderMetadata | undefined,
	update: unknown,
): ProviderMetadata | undefined {
	const next = toProviderMetadata(update);
	if (next === undefined) return base;
	if (base === undefined) return next;
	const merged: ProviderMetadata = { ...base };
	for (const [provider, values] of Object.entries(next)) {
		merged[provider] = { ...merged[provider], ...values };
	}
	return merged;
}

function toUsage(usage: LanguageModelUsage): GenerationUsage {
	const raw: JsonValue | undefined =
		usage.raw === undefined ? undefined : JSON.parse(JSON.stringify(usage.raw));
	const entries: [string, number | JsonValue | undefined][] = [
		["inputTokens", usage.inputTokens],
		["outputTokens", usage.outputTokens],
		["totalTokens", usage.totalTokens],
		["reasoningTokens", usage.outputTokenDetails?.reasoningTokens],
		["cachedInputTokens", usage.inputTokenDetails?.cacheReadTokens],
		["cacheWriteInputTokens", usage.inputTokenDetails?.cacheWriteTokens],
		["raw", raw],
	];
	return Object.fromEntries(entries.filter(([, value]) => value !== undefined));
}

// Tools without execute: the SDK only returns the calls and never loops.
function toToolSet(tools: readonly LlmTool[]): ToolSet {
	return Object.fromEntries(
		tools.map((definition) => [
			definition.name,
			tool({
				description: definition.description,
				inputSchema: jsonSchema(definition.inputSchema),
			}),
		]),
	);
}

function toToolInput(input: unknown): JsonValue {
	if (input === undefined) return {};
	const result = JsonValueSchema.safeParse(JSON.parse(JSON.stringify(input)));
	return result.success ? result.data : null;
}

const ENCRYPTED_REASONING = "reasoning.encrypted_content";

// The ChatGPT plan route requires store: false, so reasoning is sent back
// encrypted; these settings override the configured ones.
function chatgptProviderOptions(
	options: GenerationSettings["providerOptions"],
): NonNullable<GenerationSettings["providerOptions"]> {
	const openai = options?.openai ?? {};
	const include = Array.isArray(openai.include)
		? openai.include.filter((value) => value !== ENCRYPTED_REASONING)
		: [];
	return {
		...options,
		openai: {
			...openai,
			store: false,
			include: [...include, ENCRYPTED_REASONING],
		},
	};
}

// The plan route rejects temperature, top_p and max_output_tokens; the
// other common params are not sent by the Responses API anyway.
function chatgptParams(
	params: GenerationSettings["params"],
): GenerationSettings["params"] {
	return params?.reasoning === undefined ? {} : { reasoning: params.reasoning };
}

type OpenPart = {
	index: number;
	providerMetadata: ProviderMetadata | undefined;
};

async function run(
	request: LlmRequest,
	recorder: RecordingFetch,
	signal: AbortSignal,
	emit: (event: LlmEvent) => void,
): Promise<void> {
	const { settings } = request;
	const chatgpt = request.provider.type === "chatgpt";
	const model = createLanguageModel(
		request.provider,
		settings.model,
		recorder.fetch,
	);
	const messages = await toModelMessages(request.messages, {
		loadFile: request.loadFile,
		loadBlob: request.loadBlob,
	});
	const tools =
		request.tools === undefined || request.tools.length === 0
			? undefined
			: toToolSet(request.tools);
	const result = streamText({
		model,
		instructions: settings.system,
		messages,
		...(tools === undefined
			? {}
			: { tools, toolChoice: request.toolChoice ?? "auto" }),
		// One LLM call per stream; GenerationRunner runs the tool loop.
		stopWhen: isStepCount(1),
		...(chatgpt ? chatgptParams(settings.params) : settings.params),
		providerOptions: chatgpt
			? chatgptProviderOptions(settings.providerOptions)
			: settings.providerOptions,
		// Retries happen in RecordingFetch, before the response starts only;
		// streamRetries is left unset, which disables retries after it starts.
		maxRetries: 0,
		abortSignal: signal,
		onError: () => {},
	});

	const open = new Map<string, OpenPart>();
	let nextIndex = 0;
	let finishMetadata: ProviderMetadata | undefined;
	const start = (partType: LlmPartType, id: string, metadata: unknown) => {
		const part = {
			index: nextIndex++,
			providerMetadata: toProviderMetadata(metadata),
		};
		open.set(`${partType}:${id}`, part);
		emit({ type: "part-start", index: part.index, partType });
	};
	const delta = (
		partType: LlmPartType,
		id: string,
		text: string,
		metadata: unknown,
	) => {
		const part = open.get(`${partType}:${id}`);
		if (part === undefined) return;
		part.providerMetadata = mergeProviderMetadata(
			part.providerMetadata,
			metadata,
		);
		if (text !== "") emit({ type: "delta", index: part.index, text });
	};
	const end = (partType: LlmPartType, id: string, metadata: unknown) => {
		const key = `${partType}:${id}`;
		const part = open.get(key);
		if (part === undefined) return;
		open.delete(key);
		const providerMetadata = mergeProviderMetadata(
			part.providerMetadata,
			metadata,
		);
		emit({
			type: "part-end",
			index: part.index,
			...(providerMetadata === undefined ? {} : { providerMetadata }),
		});
	};

	for await (const part of result.fullStream) {
		switch (part.type) {
			case "text-start":
				start("text", part.id, part.providerMetadata);
				break;
			case "reasoning-start":
				start("reasoning", part.id, part.providerMetadata);
				break;
			case "text-delta":
				delta("text", part.id, part.text, part.providerMetadata);
				break;
			case "reasoning-delta":
				delta("reasoning", part.id, part.text, part.providerMetadata);
				break;
			case "text-end":
				end("text", part.id, part.providerMetadata);
				break;
			case "reasoning-end":
				end("reasoning", part.id, part.providerMetadata);
				break;
			case "tool-call": {
				// Provider-executed tools are not supported yet.
				if (part.providerExecuted === true) break;
				// Calls whose input the SDK could not parse arrive here too, marked
				// invalid and with the raw input text, followed by a tool-error that
				// is ignored; the tool runner turns them into error results.
				const providerMetadata = toProviderMetadata(part.providerMetadata);
				emit({
					type: "tool-call",
					index: nextIndex++,
					toolCallId: part.toolCallId,
					toolName: part.toolName,
					input: toToolInput(part.input),
					...(providerMetadata === undefined ? {} : { providerMetadata }),
				});
				break;
			}
			case "finish-step":
				finishMetadata = toProviderMetadata(part.providerMetadata);
				break;
			case "finish":
				emit({ type: "usage", usage: toUsage(part.totalUsage) });
				emit({
					type: "finish",
					finishReason: part.finishReason,
					...(finishMetadata === undefined
						? {}
						: { providerMetadata: finishMetadata }),
				});
				return;
			case "error":
				emit({ type: "error", ...normalizeError(part.error, signal) });
				return;
			case "abort":
				emit({ type: "error", ...normalizeError(undefined, signal) });
				return;
		}
	}
}

// Streams a generation as normalized events. The request starts immediately;
// the returned stream can be iterated once, and stopping the iteration early
// aborts the request.
export function streamLlm(
	request: LlmRequest,
	options: LlmAdapterOptions = {},
): LlmStream {
	const queue = new EventQueue<LlmEvent>();
	const controller = new AbortController();
	const external = request.signal;
	const onAbort = () => controller.abort(external?.reason);
	if (external?.aborted) onAbort();
	else external?.addEventListener("abort", onAbort, { once: true });

	const recorder = new RecordingFetch({
		fetch: options.fetch ?? globalThis.fetch,
		extraBody: request.settings.extraBody,
		signal: controller.signal,
		retry: options.retry,
		now: options.now ?? Date.now,
		random: options.random ?? Math.random,
		onRetry: (event) => queue.push({ type: "retrying", ...event }),
	});

	let terminated = false;
	const emit = (event: LlmEvent) => {
		if (terminated) return;
		if (event.type === "finish" || event.type === "error") terminated = true;
		queue.push(event);
	};
	run(request, recorder, controller.signal, emit)
		.catch((error: unknown) => {
			emit({ type: "error", ...normalizeError(error, controller.signal) });
		})
		.finally(() => {
			external?.removeEventListener("abort", onAbort);
			queue.close();
		});

	let iterated = false;
	return {
		raw: () => recorder.raw(),
		[Symbol.asyncIterator]() {
			if (iterated) throw new Error("An LlmStream can only be iterated once");
			iterated = true;
			const events = queue.drain();
			return {
				next: () => events.next(),
				return: async (value?: unknown) => {
					if (!terminated) controller.abort();
					await events.return(undefined);
					return { done: true, value };
				},
				[Symbol.asyncIterator]() {
					return this;
				},
			};
		},
	};
}
