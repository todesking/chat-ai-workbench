import { resolvedProvider } from "../config/providers.ts";
import type { Db } from "../db/database.ts";
import { getMessageStatus } from "../db/messages.ts";
import type { Message } from "../db/schema.ts";
import type {
	LlmError,
	LlmEvent,
	LlmRawData,
	LlmRequest,
	LlmStream,
} from "../llm/types.ts";
import type { Config } from "../shared/config.ts";
import type { ProviderMetadata } from "../shared/content.ts";
import type {
	GenerationAttempt,
	GenerationStatus,
	GenerationUsage,
	ResponseChunk,
} from "../shared/generation.ts";
import type { JsonValue } from "../shared/json-value.ts";
import type { GenerationProviderSource, StreamLlmFunction } from "./runner.ts";

export {
	EMPTY_MODEL_CONTEXT,
	migrationsBefore,
	saveTestLlmCall,
	saveTestToolRuns,
} from "../db/test-helpers.ts";
export { pdfBytes } from "../tools/web-fetch/fixtures.ts";

// The raw data a MockLlmStream reports. The chunks of the emitted events
// (`responseChunks`) belong to the last attempt, after its own.
export type MockRawData = {
	requestBody: string | undefined;
	attempts: (GenerationAttempt & { responseChunks?: ResponseChunk[] })[];
	responseChunks: ResponseChunk[];
};

// A hand-driven LlmStream: tests push events and the runner consumes them.
// Aborting the request signal ends it with `error {code: "aborted"}`, like
// the real adapter.
export class MockLlmStream implements LlmStream {
	readonly request: LlmRequest;
	rawData: MockRawData = {
		requestBody: '{"mock":true}',
		responseChunks: [],
		attempts: [{ startedAt: 0, finishedAt: 1, status: 200 }],
	};
	readonly #queue: LlmEvent[] = [];
	#closed = false;
	#wake: (() => void) | undefined;
	#nextIndex = 0;

	constructor(request: LlmRequest) {
		this.request = request;
		const onAbort = () =>
			this.fail({
				code: "aborted",
				message: "Generation aborted",
				retryable: false,
			});
		if (request.signal?.aborted) onAbort();
		else request.signal?.addEventListener("abort", onAbort, { once: true });
	}

	get closed(): boolean {
		return this.#closed;
	}

	emit(...events: LlmEvent[]): void {
		if (this.#closed) return;
		for (const event of events) {
			this.#queue.push(event);
			this.rawData.responseChunks.push({
				t: this.rawData.responseChunks.length,
				data: JSON.stringify(event),
			});
		}
		this.#notify();
	}

	// Emits a complete text part made of the given deltas.
	text(...deltas: string[]): void {
		const index = this.#nextIndex++;
		this.emit(
			{ type: "part-start", index, partType: "text" },
			...deltas.map((text): LlmEvent => ({ type: "delta", index, text })),
			{ type: "part-end", index },
		);
	}

	// Emits a tool call with the next part index.
	toolCall(
		toolCallId: string,
		toolName: string,
		input: JsonValue,
		providerMetadata?: ProviderMetadata,
	): void {
		this.emit({
			type: "tool-call",
			index: this.#nextIndex++,
			toolCallId,
			toolName,
			input,
			...(providerMetadata === undefined ? {} : { providerMetadata }),
		});
	}

	finish(
		finishReason = "stop",
		usage: GenerationUsage = { inputTokens: 1, outputTokens: 2 },
		providerUsage?: JsonValue,
	): void {
		this.emit(
			{
				type: "usage",
				usage,
				...(providerUsage === undefined ? {} : { providerUsage }),
			},
			{ type: "finish", finishReason },
		);
		this.close();
	}

	fail(error: LlmError): void {
		this.emit({ type: "error", ...error });
		this.close();
	}

	close(): void {
		this.#closed = true;
		this.#notify();
	}

	raw(): LlmRawData {
		const { requestBody, attempts, responseChunks } = structuredClone(
			this.rawData,
		);
		return {
			requestBody,
			attempts: attempts.map((attempt, i) => ({
				...attempt,
				responseChunks: [
					...(attempt.responseChunks ?? []),
					...(i === attempts.length - 1 ? responseChunks : []),
				],
			})),
		};
	}

	#notify(): void {
		const wake = this.#wake;
		this.#wake = undefined;
		wake?.();
	}

	async *[Symbol.asyncIterator](): AsyncGenerator<LlmEvent> {
		while (true) {
			const event = this.#queue.shift();
			if (event !== undefined) {
				yield event;
				continue;
			}
			if (this.#closed) return;
			await new Promise<void>((resolve) => {
				this.#wake = resolve;
			});
		}
	}
}

export async function settle(rounds = 5): Promise<void> {
	for (let i = 0; i < rounds; i++) {
		await new Promise<void>((resolve) => setImmediate(resolve));
	}
}

export type MockLlm = {
	streamLlm: StreamLlmFunction;
	streams: MockLlmStream[];
	// The next stream the runner opens (waits for it).
	next(): Promise<MockLlmStream>;
};

// `respond` runs on each new stream, e.g. to answer title generations
// automatically.
export function mockLlm(respond?: (stream: MockLlmStream) => void): MockLlm {
	const streams: MockLlmStream[] = [];
	let taken = 0;
	return {
		streams,
		streamLlm: (request) => {
			const stream = new MockLlmStream(request);
			streams.push(stream);
			respond?.(stream);
			return stream;
		},
		async next() {
			for (let i = 0; i < 100; i++) {
				const stream = streams[taken];
				if (stream !== undefined) {
					taken++;
					return stream;
				}
				await new Promise<void>((resolve) => setImmediate(resolve));
			}
			throw new Error("The runner did not open a stream");
		},
	};
}

// Resolves the providers of the config with the key from `apiKey`.
export function testProviders(
	getConfig: () => Config,
	options: {
		apiKey?: (name: string) => Promise<string | undefined>;
		invalidate?: (name: string) => void;
		toolApiKey?: (tool: string) => Promise<string | undefined>;
		invalidateToolApiKey?: (tool: string) => void;
	} = {},
): GenerationProviderSource {
	return {
		resolve: async (name) => {
			const { providers } = getConfig();
			const provider = Object.hasOwn(providers, name)
				? providers[name]
				: undefined;
			if (provider === undefined) throw new Error(`Provider ${name} not found`);
			return resolvedProvider(provider, await options.apiKey?.(name));
		},
		invalidate: options.invalidate ?? (() => {}),
		resolveToolApiKey: options.toolApiKey ?? (async () => undefined),
		invalidateToolApiKey: options.invalidateToolApiKey ?? (() => {}),
	};
}

export function withStatus(
	db: Db,
	message: Message | undefined,
): (Message & { status: GenerationStatus }) | undefined {
	return message && { ...message, status: getMessageStatus(db, message) };
}
