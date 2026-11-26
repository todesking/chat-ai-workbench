import * as z from "zod";
import { JsonValueSchema } from "../settings.ts";
import type { GenerationErrorInfo } from "./events.ts";

export type GenerationRequestErrorCode =
	// Neither a message nor a generation was requested.
	| "empty_request"
	// The node right before the generation position is not a user message.
	| "invalid_generation_position"
	| "provider_not_found"
	// The parent message is still being generated.
	| "parent_streaming"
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

const GenerationErrorInfoSchema = z.object({
	code: z.string(),
	message: z.string(),
	status: z.number().optional(),
	details: JsonValueSchema.optional(),
});

export function serializeGenerationError(error: GenerationErrorInfo): string {
	return JSON.stringify(error);
}

// Reads generations.error; plain (non-JSON) text becomes an `unknown` error.
export function parseGenerationError(
	text: string | null,
): GenerationErrorInfo | null {
	if (text === null) return null;
	try {
		const result = GenerationErrorInfoSchema.safeParse(JSON.parse(text));
		if (result.success) {
			const { code, message, status, details } = result.data;
			return {
				code,
				message,
				...(status === undefined ? {} : { status }),
				...(details === undefined ? {} : { details }),
			};
		}
	} catch {}
	return { code: "unknown", message: text };
}
