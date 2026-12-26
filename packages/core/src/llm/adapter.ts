import {
	type ContextTool,
	type GenerationUsage,
	type JsonValue,
	JsonValueSchema,
	type LlmPartType,
	type ProviderMetadata,
	ProviderMetadataSchema,
} from "@caw/shared";
import {
	isStepCount,
	jsonSchema,
	type LanguageModelUsage,
	streamText,
	type ToolSet,
	tool,
} from "ai";
import { type ProviderDriver, providerDriver } from "./drivers/index.ts";
import { LlmConfigError, normalizeError } from "./errors.ts";
import { OPENAI_COMPACTION_KIND, toModelMessages } from "./messages.ts";
import { RecordingFetch } from "./recording-fetch.ts";
import type {
	LlmAdapterOptions,
	LlmEvent,
	LlmRequest,
	LlmStream,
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
	const entries: [string, number | undefined][] = [
		["inputTokens", usage.inputTokens],
		["outputTokens", usage.outputTokens],
		["totalTokens", usage.totalTokens],
		["reasoningTokens", usage.outputTokenDetails?.reasoningTokens],
		["cachedInputTokens", usage.inputTokenDetails?.cacheReadTokens],
		["cacheWriteInputTokens", usage.inputTokenDetails?.cacheWriteTokens],
	];
	return Object.fromEntries(entries.filter(([, value]) => value !== undefined));
}

function toProviderUsage(usage: LanguageModelUsage): JsonValue | undefined {
	return usage.raw === undefined
		? undefined
		: JSON.parse(JSON.stringify(usage.raw));
}

type HostedTools = NonNullable<ProviderDriver["hostedTools"]>;

function toSdkTool(
	{ name, description, inputSchema, hosted }: ContextTool,
	hostedTools: HostedTools,
): ToolSet[string] {
	// Without execute: the SDK only returns the calls and never loops.
	if (hosted === undefined) {
		return tool({ description, inputSchema: jsonSchema(inputSchema) });
	}
	const create = Object.hasOwn(hostedTools, name)
		? hostedTools[name]
		: undefined;
	if (create === undefined) {
		throw new LlmConfigError(`The provider has no tool ${name} of its own`);
	}
	return create(hosted.options);
}

function toJsonValue(value: unknown): JsonValue {
	if (value === undefined) return {};
	const result = JsonValueSchema.safeParse(JSON.parse(JSON.stringify(value)));
	return result.success ? result.data : null;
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
	const driver = providerDriver(request.provider.type);
	const hostedTools = driver.hostedTools ?? {};
	const model = driver.createModel(
		request.provider,
		settings.model,
		recorder.fetch,
	);
	const call = driver.prepareCall(
		{ params: settings.params, providerOptions: settings.providerOptions },
		{ ...settings, disableCompaction: request.disableCompaction ?? false },
	);
	const messages = await toModelMessages(request.messages, {
		loadFile: request.loadFile,
		loadBlob: request.loadBlob,
	});
	const tools =
		request.tools === undefined || request.tools.length === 0
			? undefined
			: Object.fromEntries(
					request.tools.map((definition) => [
						definition.name,
						toSdkTool(definition, hostedTools),
					]),
				);
	const result = streamText({
		model,
		instructions: settings.system,
		messages,
		...(tools === undefined
			? {}
			: { tools, toolChoice: request.toolChoice ?? "auto" }),
		// One LLM call per stream; GenerationRunner runs the tool loop.
		stopWhen: isStepCount(1),
		...call.params,
		providerOptions: call.providerOptions,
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

	const hostedResult = (
		{ toolCallId, toolName }: { toolCallId: string; toolName: string },
		output: unknown,
		isError: boolean,
	) => {
		if (!Object.hasOwn(hostedTools, toolName)) return;
		emit({
			type: "tool-result",
			index: nextIndex++,
			toolCallId,
			toolName,
			output: toJsonValue(output),
			isError,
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
				const providerExecuted = part.providerExecuted === true;
				// Such as those that only extraBody turned on, whose parts are not
				// known to be accepted when sent back.
				if (providerExecuted && !Object.hasOwn(hostedTools, part.toolName)) {
					break;
				}
				// Calls whose input the SDK could not parse arrive here too, marked
				// invalid and with the raw input text, followed by a tool-error that
				// is ignored (it is not marked as provider-executed); the tool
				// runner turns them into error results.
				const providerMetadata = toProviderMetadata(part.providerMetadata);
				emit({
					type: "tool-call",
					index: nextIndex++,
					toolCallId: part.toolCallId,
					toolName: part.toolName,
					input: toJsonValue(part.input),
					...(providerMetadata === undefined ? {} : { providerMetadata }),
					...(providerExecuted ? { providerExecuted } : {}),
				});
				break;
			}
			case "tool-result":
				if (part.providerExecuted === true) {
					hostedResult(part, part.output, false);
				}
				break;
			case "tool-error":
				if (part.providerExecuted === true) {
					hostedResult(part, part.error, true);
				}
				break;
			case "custom": {
				if (part.kind !== OPENAI_COMPACTION_KIND) break;
				const providerMetadata = toProviderMetadata(part.providerMetadata);
				const { itemId, encryptedContent } = providerMetadata?.openai ?? {};
				// The SDK would silently leave it out when it is sent back, and the
				// history it stands for with it.
				if (providerMetadata === undefined || !itemId || !encryptedContent) {
					break;
				}
				emit({ type: "compaction", index: nextIndex++, providerMetadata });
				break;
			}
			case "finish-step":
				finishMetadata = toProviderMetadata(part.providerMetadata);
				break;
			case "finish": {
				const providerUsage = toProviderUsage(part.totalUsage);
				emit({
					type: "usage",
					usage: toUsage(part.totalUsage),
					...(providerUsage === undefined ? {} : { providerUsage }),
				});
				// The providers end normally when the stream closes early.
				if (part.finishReason === "interrupted") {
					emit({
						type: "error",
						code: "stream_error",
						message: "The response ended before it was complete",
						retryable: true,
					});
					return;
				}
				emit({
					type: "finish",
					finishReason: part.finishReason,
					...(finishMetadata === undefined
						? {}
						: { providerMetadata: finishMetadata }),
				});
				return;
			}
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
