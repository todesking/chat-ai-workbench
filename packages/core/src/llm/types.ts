import type { ProviderType } from "../config/schema.ts";
import type {
	FilePart,
	GenerationAttempt,
	GenerationUsage,
	MessageContent,
	MessageRole,
	ProviderMetadata,
	ResponseChunk,
} from "../db/json.ts";
import type { GenerationSettings, JsonValue } from "../settings.ts";

export type FetchFunction = (
	input: string | URL | Request,
	init?: RequestInit,
) => Promise<Response>;

// A provider config with its API key already resolved.
export type ResolvedProvider = {
	type: ProviderType;
	baseURL?: string;
	headers?: Record<string, string>;
	apiKey?: string;
};

export type LlmMessage = {
	role: MessageRole;
	content: MessageContent;
};

export type LoadFile = (part: FilePart) => Uint8Array | Promise<Uint8Array>;

export type LoadBlob = (hash: string) => Uint8Array | Promise<Uint8Array>;

export type LlmRequest = {
	provider: ResolvedProvider;
	settings: GenerationSettings;
	messages: LlmMessage[];
	signal?: AbortSignal;
	// Required when the messages contain file parts.
	loadFile?: LoadFile;
	// Required when the messages contain tool results with a body.
	loadBlob?: LoadBlob;
};

export type LlmPartType = "text" | "reasoning";

export type LlmErrorCode =
	| "aborted"
	| "network_error"
	| "rate_limited"
	| "quota_exceeded"
	| "authentication_failed"
	| "invalid_request"
	| "server_error"
	| "http_error"
	| "stream_error"
	| "invalid_response"
	| "invalid_config"
	| "unknown";

export type LlmError = {
	code: LlmErrorCode;
	message: string;
	status?: number;
	// The provider's error body (parsed when it is JSON) or error payload.
	details?: JsonValue;
	retryable: boolean;
};

export type LlmEvent =
	| { type: "part-start"; index: number; partType: LlmPartType }
	| { type: "delta"; index: number; text: string }
	| { type: "part-end"; index: number; providerMetadata?: ProviderMetadata }
	| { type: "usage"; usage: GenerationUsage }
	| {
			type: "finish";
			finishReason: string;
			providerMetadata?: ProviderMetadata;
	  }
	| { type: "retrying"; attempt: number; delayMs: number; reason: string }
	| ({ type: "error" } & LlmError);

export type LlmRawData = {
	// The final request body as sent (after extraBody was applied).
	requestBody: string | undefined;
	responseChunks: ResponseChunk[];
	attempts: GenerationAttempt[];
};

export type LlmStream = AsyncIterable<LlmEvent> & {
	// A snapshot of the raw data recorded so far; safe to call at any time.
	raw(): LlmRawData;
};

export type RetryOptions = {
	maxRetries?: number;
	baseDelayMs?: number;
	maxRetryAfterMs?: number;
};

export type LlmAdapterOptions = {
	fetch?: FetchFunction;
	retry?: RetryOptions;
	now?: () => number;
	random?: () => number;
};
