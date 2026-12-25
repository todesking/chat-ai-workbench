import type { ContentPart, GenerationErrorInfo } from "@caw/shared";
import type { Providers } from "../config/providers.ts";
import type { ConfigStore } from "../config/store.ts";
import type { LlmCallRecord, ToolRunRecord } from "../db/generation-records.ts";
import type { LlmRequest, LlmStream } from "../llm/types.ts";

export type GenerationConfigSource = Pick<ConfigStore, "getConfig">;

export type GenerationProviderSource = Pick<
	Providers,
	"resolve" | "invalidate" | "resolveToolApiKey" | "invalidateToolApiKey"
>;

export type StreamLlmFunction = (request: LlmRequest) => LlmStream;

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
	readonly parts: ContentPart[];
	readonly llmCalls: readonly RecordedLlmCall[];
	readonly toolRuns: readonly ToolRunRecord[];
};
