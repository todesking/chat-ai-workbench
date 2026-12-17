import type * as z from "zod";
import type { ProjectDocumentRead } from "../projects/read.ts";
import type { ProjectDocumentSearchHit } from "../projects/search.ts";
import type { ToolResultBlob } from "../shared/content.ts";
import type { JsonValue } from "../shared/json-value.ts";
import { type SettingsIssue, zodIssues } from "../shared/settings.ts";

export type ToolFetchInit = {
	// Defaults to GET.
	method?: "GET" | "POST";
	headers: Record<string, string>;
	body?: string;
	redirect: "manual";
	signal: AbortSignal;
};

// The parts of a ReadableStream reader used by tools (structural, so that
// both the global and undici's stream types fit).
export type ByteStreamReader = {
	read(): Promise<
		{ done: false; value: Uint8Array } | { done: true; value?: Uint8Array }
	>;
	cancel(reason?: unknown): Promise<void>;
	releaseLock(): void;
};

export type ToolFetchResponse = {
	status: number;
	headers: { get(name: string): string | null };
	body: { getReader(): ByteStreamReader } | null;
};

// Performs a single HTTP request (GET unless `init.method` says otherwise)
// without following redirects.
export type ToolFetch = (
	url: string,
	init: ToolFetchInit,
) => Promise<ToolFetchResponse>;

// A key-value store kept across calls, private to one tool.
export type ToolCache = {
	get(key: string): JsonValue | undefined;
	set(key: string, value: JsonValue): void;
};

// The store behind every tool's cache, namespaced by tool name.
export type ToolCacheStore = {
	get(tool: string, key: string): JsonValue | undefined;
	set(tool: string, key: string, value: JsonValue): void;
};

// The documents of the project a generation runs in, bound to that project.
export type ProjectDocumentReader = {
	// Throws RepositoryError invalid_query when the query has no terms (or too
	// many).
	search(query: string, limit: number): ProjectDocumentSearchHit[];
	// Throws RepositoryError not_found for a document outside the project.
	read(
		documentId: string,
		options: { offset: number; maxChars: number },
	): ProjectDocumentRead;
};

export type ToolContext = {
	signal: AbortSignal;
	// Stores the bytes as a blob and returns its hash.
	saveBlob(data: Uint8Array, mediaType: string): string | Promise<string>;
	// Returns undefined for unknown hashes.
	readBlob(hash: string): { data: Uint8Array; mediaType: string } | undefined;
	fetch: ToolFetch;
	now(): Date;
	cache: ToolCache;
	// The tool's API key from `tools.<name>.apiKey` in config.json, or
	// undefined when none is configured. Rejects with an ApiKeyError when the
	// key cannot be resolved. The value must never appear in results.
	apiKey(): Promise<string | undefined>;
	// Called after the key was rejected, so that it is resolved again.
	invalidateApiKey(): void;
	// Given to the project document tools of a reply in a project.
	projectDocuments?: ProjectDocumentReader;
};

// What a registry needs to run any of its tools; it gives each tool the part
// of `cache` under the tool's name, and the API key of that name.
export type ToolExecutionContext = Omit<
	ToolContext,
	"cache" | "apiKey" | "invalidateApiKey"
> & {
	cache: ToolCacheStore;
	apiKey(tool: string): Promise<string | undefined>;
	invalidateApiKey(tool: string): void;
};

export function toolCacheFor(store: ToolCacheStore, tool: string): ToolCache {
	return {
		get: (key) => store.get(tool, key),
		set: (key, value) => store.set(tool, key, value),
	};
}

export function toolContextFor(
	ctx: ToolExecutionContext,
	tool: string,
): ToolContext {
	return {
		...ctx,
		cache: toolCacheFor(ctx.cache, tool),
		apiKey: () => ctx.apiKey(tool),
		invalidateApiKey: () => ctx.invalidateApiKey(tool),
	};
}

export type ToolResult = {
	output: JsonValue;
	// Text sent to the model along with the output.
	body?: ToolResultBlob;
	// Kept for the record only.
	raw?: ToolResultBlob;
	isError?: boolean;
};

export type ToolDefinition<Input, Options> = {
	name: string;
	// Shown to the model; written in English.
	description: string;
	inputSchema: z.ZodType<Input>;
	optionsSchema: z.ZodType<Options>;
	execute(
		input: Input,
		options: Options,
		ctx: ToolContext,
	): Promise<ToolResult>;
};

export type ToolBindResult =
	| { ok: true; run(ctx: ToolContext): Promise<ToolResult> }
	| { ok: false; target: "input" | "options"; issues: SettingsIssue[] };

// A tool with its input and option types erased, as held by a registry.
export type Tool = {
	name: string;
	description: string;
	inputSchema: z.ZodType;
	optionsSchema: z.ZodType;
	// Validates the input and options and returns a function that runs the tool.
	bind(input: unknown, options: unknown): ToolBindResult;
};

export function defineTool<Input, Options>(
	definition: ToolDefinition<Input, Options>,
): Tool {
	return {
		name: definition.name,
		description: definition.description,
		inputSchema: definition.inputSchema,
		optionsSchema: definition.optionsSchema,
		bind(input, options) {
			const parsedOptions = definition.optionsSchema.safeParse(options);
			if (!parsedOptions.success) {
				return {
					ok: false,
					target: "options",
					issues: zodIssues(parsedOptions.error),
				};
			}
			const parsedInput = definition.inputSchema.safeParse(input);
			if (!parsedInput.success) {
				return {
					ok: false,
					target: "input",
					issues: zodIssues(parsedInput.error),
				};
			}
			return {
				ok: true,
				run: (ctx) =>
					definition.execute(parsedInput.data, parsedOptions.data, ctx),
			};
		},
	};
}
