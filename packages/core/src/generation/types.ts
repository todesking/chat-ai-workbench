import type { ContentPart, GenerationErrorInfo } from "@caw/shared";
import type { Providers } from "../config/providers.ts";
import type { ConfigStore } from "../config/store.ts";
import type { Db } from "../db/database.ts";
import type { LlmCallRecord, ToolRunRecord } from "../db/generation-records.ts";
import type { LlmRequest, LlmStream } from "../llm/types.ts";
import type { ToolRegistry } from "../tools/registry.ts";
import type { ToolFetch } from "../tools/types.ts";

export type GenerationConfigSource = Pick<ConfigStore, "getConfig">;

export type GenerationProviderSource = Pick<
	Providers,
	"resolve" | "invalidate" | "resolveToolApiKey" | "invalidateToolApiKey"
>;

export type StreamLlmFunction = (request: LlmRequest) => LlmStream;

// What every generation of a runner shares.
export type ExecutionEnvironment = {
	db: Db;
	config: GenerationConfigSource;
	providers: GenerationProviderSource;
	streamLlm: StreamLlmFunction;
	// The tools the generation settings may enable.
	tools: ToolRegistry;
	// `tools` and the project document tools.
	toolsWithProjectDocuments: ToolRegistry;
	toolFetch: ToolFetch;
	now: () => number;
};

export type Outcome =
	| { status: "complete" }
	| { status: "aborted" }
	| { status: "error"; error: GenerationErrorInfo };

export type RecordedLlmCall = {
	record: LlmCallRecord;
	stream: LlmStream | undefined;
};

// The state of a running generation that the recorder saves.
export type GenerationProgress = {
	readonly parts: readonly ContentPart[];
	readonly llmCalls: readonly RecordedLlmCall[];
	readonly toolRuns: readonly ToolRunRecord[];
};
