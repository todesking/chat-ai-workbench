import type {
	FilePart,
	GenerationAttempt,
	GenerationSettings,
	GenerationUsage,
	JsonObject,
	JsonValue,
	LlmPartType,
	MessageContent,
	MessageRole,
	ProviderMetadata,
	ProviderType,
	ResponseChunk,
} from "@caw/shared";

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

export type LlmTool = {
	name: string;
	description: string;
	// A JSON Schema for the tool's input.
	inputSchema: JsonObject;
	// Set for a tool the provider runs, which the driver builds from the
	// options.
	hosted?: { options: JsonObject };
};

export type LlmToolChoice = "auto" | "none";

export type LlmRequest = {
	provider: ResolvedProvider;
	settings: GenerationSettings;
	messages: LlmMessage[];
	signal?: AbortSignal;
	// Required when the messages contain file parts.
	loadFile?: LoadFile;
	// Required when the messages contain tool results with a body.
	loadBlob?: LoadBlob;
	// Tools the model may call. They are never executed by the adapter: calls
	// are returned as tool-call events and the stream ends after one LLM call.
	// The calls of hosted tools are followed by the provider's results.
	tools?: LlmTool[];
	// Defaults to "auto".
	toolChoice?: LlmToolChoice;
};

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
	| {
			type: "tool-call";
			index: number;
			toolCallId: string;
			toolName: string;
			// The raw input text when the model's input could not be parsed as JSON.
			input: JsonValue;
			providerMetadata?: ProviderMetadata;
			// Run by the provider, whose result follows as a tool-result event.
			providerExecuted?: true;
	  }
	| {
			// The result of a call the provider ran.
			type: "tool-result";
			index: number;
			toolCallId: string;
			toolName: string;
			output: JsonValue;
			isError: boolean;
	  }
	| {
			// The provider has compacted the history up to here.
			type: "compaction";
			index: number;
			providerMetadata: ProviderMetadata;
	  }
	| {
			type: "usage";
			usage: GenerationUsage;
			// The usage as the provider returned it.
			providerUsage?: JsonValue;
	  }
	| {
			type: "finish";
			finishReason: string;
			providerMetadata?: ProviderMetadata;
	  }
	| { type: "retrying"; attempt: number; delayMs: number; reason: string }
	| ({ type: "error" } & LlmError);

// One HTTP request of an LLM call with the response chunks received for it,
// `t` in milliseconds from the attempt's start.
export type LlmRawAttempt = GenerationAttempt & {
	responseChunks: ResponseChunk[];
};

export type LlmRawData = {
	// The final request body as sent (after extraBody was applied), the same
	// for every attempt.
	requestBody: string | undefined;
	attempts: LlmRawAttempt[];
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
