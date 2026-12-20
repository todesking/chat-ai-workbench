export type GenerationRequestErrorCode =
	// Neither a message nor a generation was requested.
	| "empty_request"
	// The node right before the generation position is not a user message.
	| "invalid_generation_position"
	| "provider_not_found"
	// The parent message is still being generated.
	| "parent_streaming"
	// The aside mark is invalid or not on a user message under an assistant
	// message.
	| "invalid_aside"
	// `source` parts on a user message, or two with the same `sourceId`.
	| "invalid_sources"
	// The conversation has no messages to generate a title from.
	| "empty_conversation"
	// A title generation of the conversation is already running.
	| "title_generation_running"
	// The runner is closing and starts no generations.
	| "shutting_down";

export class GenerationRequestError extends Error {
	override name = "GenerationRequestError";
	readonly code: GenerationRequestErrorCode;

	constructor(code: GenerationRequestErrorCode, message: string) {
		super(message);
		this.code = code;
	}
}

// The result of a generation could not be saved; only its status was.
export const SAVE_FAILED_ERROR_CODE = "save_failed";

// A URL of the user message could not be fetched before the first LLM call
// (prefetchUrls with onError "fail").
export const PREFETCH_FAILED_ERROR_CODE = "prefetch_failed";
