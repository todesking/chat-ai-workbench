import {
	type JsonValue,
	type SettingsIssue,
	type ToolResultBlob,
	type ToolResultSource,
	zodIssues,
} from "@caw/shared";
import type * as z from "zod";
import type { ProjectDocumentReader } from "../projects/reader.ts";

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

export type SourceKind = "search" | "url" | "file";

export type ToolContext = {
	signal: AbortSignal;
	// The ID of the call's source number `index` (from 0), which no other source
	// of the conversation so far has.
	sourceId(kind: SourceKind, index: number): string;
	// Stores the bytes as a blob and returns its hash.
	saveBlob(data: Uint8Array, mediaType: string): string | Promise<string>;
	// Returns undefined for unknown hashes. The blob behind a hash in `cache`
	// may have been deleted: take that as a cache miss.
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
	// The sources whose markers the output or the body has; for the record only.
	sources?: ToolResultSource[];
	isError?: boolean;
};

export type ToolDefinition<Input, Options> = {
	name: string;
	// Shown to the model; written in English.
	description: string;
	inputSchema: z.ZodType<Input>;
	optionsSchema: z.ZodType<Options>;
	// Whether its results come with `sources` for the model to cite.
	givesSources?: boolean;
	execute(
		input: Input,
		options: Options,
		ctx: ToolContext,
	): Promise<ToolResult>;
};

export type ToolBindResult =
	| { ok: true; run(ctx: ToolContext): Promise<ToolResult> }
	| { ok: false; target: "input" | "options"; issues: SettingsIssue[] };

// A tool the application runs, with its input and option types erased.
export type AppTool = {
	kind: "app";
	name: string;
	description: string;
	inputSchema: z.ZodType;
	optionsSchema: z.ZodType;
	givesSources: boolean;
	// Validates the input and options and returns a function that runs the tool.
	bind(input: unknown, options: unknown): ToolBindResult;
};

// A tool a provider runs within its response. The drivers of the providers
// that have it (`hostedTools`) turn its options into the provider's form.
export type HostedTool = {
	kind: "hosted";
	name: string;
	// Shown to the user only.
	description: string;
	optionsSchema: z.ZodType;
};

// A tool as held by a registry.
export type Tool = AppTool | HostedTool;

export function defineTool<Input, Options>(
	definition: ToolDefinition<Input, Options>,
): AppTool {
	return {
		kind: "app",
		name: definition.name,
		description: definition.description,
		inputSchema: definition.inputSchema,
		optionsSchema: definition.optionsSchema,
		givesSources: definition.givesSources ?? false,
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
