export type MessageErrorCode =
	// Neither a message nor a generation was requested.
	| "empty_request"
	// The aside mark is invalid or not on a user message under an assistant
	// message.
	| "invalid_aside"
	// `source` parts on a user message, or two with the same `sourceId`.
	| "invalid_sources";

// A message breaks the rules for posted and imported messages.
export class MessageError extends Error {
	override name = "MessageError";
	readonly code: MessageErrorCode;

	constructor(code: MessageErrorCode, message: string) {
		super(message);
		this.code = code;
	}
}
