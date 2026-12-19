import * as z from "zod";
import { errorMessage } from "../error-message.ts";
import { readBody } from "./response-body.ts";
import type { ToolContext, ToolFetchResponse } from "./types.ts";

// Helpers shared by the tools calling Kagi's APIs.

export type KagiErrorDetail = { code?: string; message?: string };

export type KagiApiKeyErrorCode = "missing_api_key" | "api_key_error";

export class KagiApiKeyError extends Error {
	readonly code: KagiApiKeyErrorCode;

	constructor(code: KagiApiKeyErrorCode, message: string) {
		super(message);
		this.code = code;
	}
}

// The key from `tools.<toolName>.apiKey`. Its value never goes into the
// messages.
export async function kagiApiKey(
	ctx: ToolContext,
	toolName: string,
): Promise<string> {
	let key: string | undefined;
	try {
		key = await ctx.apiKey();
	} catch (error) {
		throw new KagiApiKeyError(
			"api_key_error",
			`Could not resolve the API key of ${toolName}: ${errorMessage(error)}`,
		);
	}
	if (key === undefined || key === "") {
		throw new KagiApiKeyError(
			"missing_api_key",
			`No API key is configured for ${toolName}. Set tools.${toolName}.apiKey in config.json to { "secret": "<name in secrets.json>" }, { "env": "<environment variable>" } or { "command": ["<argv>", "..."] }.`,
		);
	}
	return key;
}

export function kagiRequestHeaders(key: string): Record<string, string> {
	return {
		authorization: `Bearer ${key}`,
		"content-type": "application/json",
		accept: "application/json",
	};
}

// Undefined when the bytes are not JSON.
export function parseJsonBytes(bytes: Uint8Array): unknown {
	try {
		return JSON.parse(new TextDecoder().decode(bytes));
	} catch {
		return undefined;
	}
}

const ErrorEntriesSchema = z.array(
	z.object({
		code: z.unknown().optional(),
		message: z.unknown().optional(),
	}),
);

// The entries of an error list in Kagi's shape (`[{ code, message, ... }]`),
// or undefined when there are none.
export function kagiErrorEntries(
	value: unknown,
): KagiErrorDetail[] | undefined {
	const parsed = ErrorEntriesSchema.safeParse(value);
	if (!parsed.success) return undefined;
	const details = parsed.data.map((entry) => {
		const detail: KagiErrorDetail = {};
		if (typeof entry.code === "string") detail.code = entry.code;
		if (typeof entry.message === "string") detail.message = entry.message;
		return detail;
	});
	return details.length === 0 ? undefined : details;
}

const ErrorBodySchema = z.object({ error: z.unknown() });

// The details of an error response body (`{ error: [...] }`).
export function kagiErrorDetails(
	bytes: Uint8Array,
): KagiErrorDetail[] | undefined {
	const parsed = ErrorBodySchema.safeParse(parseJsonBytes(bytes));
	return parsed.success ? kagiErrorEntries(parsed.data.error) : undefined;
}

// ": <message>; <message>" for the details with a message, or "".
export function kagiErrorSuffix(
	details: readonly KagiErrorDetail[] | undefined,
): string {
	const messages = (details ?? []).flatMap((detail) =>
		detail.message === undefined ? [] : [detail.message],
	);
	return messages.length === 0 ? "" : `: ${messages.join("; ")}`;
}

export function isKagiAuthenticationStatus(status: number): boolean {
	return status === 401 || status === 403;
}

// The body of an error response, or undefined when it cannot be read whole.
// Rethrows when the signal is aborted.
export async function readErrorBody(
	response: ToolFetchResponse,
	maxBytes: number,
	signal: AbortSignal,
): Promise<Uint8Array | undefined> {
	try {
		return await readBody(
			response,
			maxBytes,
			signal,
			() => new Error("Too large"),
		);
	} catch (error) {
		if (signal.aborted) throw error;
		return undefined;
	}
}
