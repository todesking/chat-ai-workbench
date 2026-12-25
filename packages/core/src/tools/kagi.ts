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
async function kagiApiKey(ctx: ToolContext, toolName: string): Promise<string> {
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

function isAuthenticationStatus(status: number): boolean {
	return status === 401 || status === 403;
}

type KagiResponse = {
	response: ToolFetchResponse;
	// When the request was sent.
	fetchedAt: string;
};

// POSTs the JSON text `body` with the API key of `toolName`, which is
// resolved again for the next request when Kagi rejects it. Throws a
// KagiApiKeyError when there is no key to send.
export async function postToKagi(
	url: string,
	body: string,
	toolName: string,
	ctx: ToolContext,
	signal: AbortSignal,
): Promise<KagiResponse> {
	const key = await kagiApiKey(ctx, toolName);
	signal.throwIfAborted();
	const fetchedAt = ctx.now().toISOString();
	const response = await ctx.fetch(url, {
		method: "POST",
		headers: {
			authorization: `Bearer ${key}`,
			"content-type": "application/json",
			accept: "application/json",
		},
		body,
		redirect: "manual",
		signal,
	});
	if (isAuthenticationStatus(response.status)) ctx.invalidateApiKey();
	return { response, fetchedAt };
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

// What an error status means, with the messages of the error body's details.
export function kagiStatusError(
	status: number,
	details: readonly KagiErrorDetail[] | undefined,
): { code: "authentication_failed" | "http_error"; message: string } {
	const suffix = kagiErrorSuffix(details);
	return isAuthenticationStatus(status)
		? {
				code: "authentication_failed",
				message: `Kagi rejected the API key (HTTP status ${status})${suffix}`,
			}
		: { code: "http_error", message: `HTTP status ${status}${suffix}` };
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
