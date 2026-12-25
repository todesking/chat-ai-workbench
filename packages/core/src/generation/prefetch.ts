import {
	DEFAULT_PREFETCH_MAX_URLS,
	type GenerationErrorInfo,
	type JsonValue,
	type PrefetchUrls,
	type ToolCallPart,
	type ToolResultPart,
} from "@caw/shared";
import type { Db } from "../db/database.ts";
import { getMessage } from "../db/messages.ts";
import type { Generation } from "../db/schema.ts";
import { WEB_FETCH_TOOL_NAME } from "../tools/web-fetch/limits.ts";
import { PREFETCH_FAILED_ERROR_CODE } from "./errors.ts";
import { newToolCallId } from "./output.ts";
import { prefetchUrlsOf } from "./prefetch-urls.ts";
import { type PlacedCall, runTools, type ToolRunTargets } from "./tool-runs.ts";
import type { Outcome } from "./types.ts";

// Fetches the URLs of the user message with web_fetch in a step of its own,
// before the first LLM call. Returns the outcome when the generation ends
// here, undefined when it goes on to the LLM.
export async function prefetch(
	{ maxUrls, onError }: PrefetchUrls,
	{ inputMessageIds }: Generation,
	targets: ToolRunTargets,
): Promise<Outcome | undefined> {
	const urls = prefetchUrlsOf(
		lastUserTexts(targets.env.db, inputMessageIds),
		maxUrls ?? DEFAULT_PREFETCH_MAX_URLS,
	);
	if (urls.length === 0) return undefined;
	if (targets.signal.aborted) return { status: "aborted" };
	const calls = urls.map((url): PlacedCall => {
		const part: ToolCallPart = {
			type: "tool-call",
			toolCallId: newToolCallId("app"),
			toolName: WEB_FETCH_TOOL_NAME,
			input: { url },
			origin: "app",
		};
		return { part, position: targets.output.addPart(part) };
	});
	const results = await runTools(targets, null, calls);
	if (results === undefined) return { status: "aborted" };
	if (onError === "continue") return undefined;
	const urlOf = new Map(
		calls.map((call, i) => [call.part.toolCallId, urls[i] ?? ""]),
	);
	const failed = results.filter((result) => result.isError);
	if (failed.length === 0) return undefined;
	return { status: "error", error: prefetchFailed(failed, urlOf) };
}

// The text parts of the last input message when it is a user message.
function lastUserTexts(db: Db, inputMessageIds: readonly string[]): string[] {
	const id = inputMessageIds.at(-1);
	const message = id === undefined ? undefined : getMessage(db, id);
	if (message?.role !== "user") return [];
	return message.content.flatMap((part) =>
		part.type === "text" ? [part.text] : [],
	);
}

function prefetchFailed(
	results: readonly ToolResultPart[],
	urlOf: ReadonlyMap<string, string>,
): GenerationErrorInfo {
	const failures = results.map((result) => ({
		url: urlOf.get(result.toolCallId) ?? "",
		code: stringField(result.output, "error") ?? "tool_failed",
		message: stringField(result.output, "message") ?? "",
	}));
	return {
		code: PREFETCH_FAILED_ERROR_CODE,
		message: `Failed to fetch ${failures
			.map((failure) => `${failure.url} (${failure.code})`)
			.join(", ")}`,
		details: { failures },
	};
}

function stringField(output: JsonValue, key: string): string | undefined {
	if (typeof output !== "object" || output === null || Array.isArray(output)) {
		return undefined;
	}
	const value = output[key];
	return typeof value === "string" ? value : undefined;
}
