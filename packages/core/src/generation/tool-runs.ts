import type { ToolCallPart, ToolResultPart } from "@caw/shared";
import { getBlob, putBlob } from "../db/blobs.ts";
import { getToolCache, putToolCache } from "../db/tool-cache.ts";
import { projectDocumentReader } from "../projects/reader.ts";
import type { ToolExecutionContext } from "../tools/types.ts";
import type { EnabledTools } from "./enabled-tools.ts";
import type { GenerationOutput } from "./output.ts";
import { sourceIdOf } from "./source-ids.ts";
import type { ExecutionEnvironment } from "./types.ts";

// A tool call part and its position in the output.
export type PlacedCall = { part: ToolCallPart; position: number };

export type ToolRunTargets = {
	env: ExecutionEnvironment;
	enabled: EnabledTools;
	output: GenerationOutput;
	signal: AbortSignal;
};

// Runs the calls of an LLM call (null: of the application) in parallel and
// adds their results to the output in the order of the calls. Returns the
// results, or undefined when the generation was aborted meanwhile.
export async function runTools(
	{ env, enabled, output, signal }: ToolRunTargets,
	llmCall: number | null,
	calls: readonly PlacedCall[],
): Promise<ToolResultPart[] | undefined> {
	const { now } = env;
	const ctx = toolExecutionContext(env, enabled, signal);
	const runs = calls.map(({ part, position }) => ({
		part,
		sourceTurn: output.takeSourceTurn(),
		seq: output.startToolRun({
			call: llmCall,
			toolCallId: part.toolCallId,
			toolName: part.toolName,
			callPart: position,
			startedAt: now(),
		}),
	}));
	const running = Promise.all(
		runs.map(async ({ part, sourceTurn, seq }) => {
			const result = await enabled.registry.execute(
				{ toolName: part.toolName, input: part.input },
				enabled.options,
				{
					...ctx,
					sourceId: (kind, index) => sourceIdOf(sourceTurn, kind, index),
				},
			);
			output.updateToolRun(seq, {
				finishedAt: now(),
				isError: result.isError ?? false,
			});
			return result;
		}),
	);
	// Tools that ignore the signal must not keep the generation running.
	running.catch(() => {});
	let results: Awaited<typeof running> | undefined;
	try {
		results = await Promise.race([
			running,
			abortPromise(signal).then(() => undefined),
		]);
	} catch (error) {
		if (signal.aborted) return undefined;
		throw error;
	}
	if (signal.aborted || results === undefined) return undefined;
	const parts: ToolResultPart[] = [];
	runs.forEach(({ part: call, seq }, i) => {
		const result = results[i];
		if (result === undefined) return;
		const part: ToolResultPart = {
			type: "tool-result",
			toolCallId: call.toolCallId,
			toolName: call.toolName,
			isError: result.isError ?? false,
			output: result.output,
			...(result.body === undefined ? {} : { body: result.body }),
			...(result.raw === undefined ? {} : { raw: result.raw }),
			...(result.sources === undefined ? {} : { sources: result.sources }),
		};
		output.updateToolRun(seq, { resultPart: output.addPart(part) });
		parts.push(part);
	});
	return parts;
}

function toolExecutionContext(
	{ db, providers, toolFetch, now }: ExecutionEnvironment,
	{ projectContext }: EnabledTools,
	signal: AbortSignal,
): Omit<ToolExecutionContext, "sourceId"> {
	return {
		signal,
		saveBlob: (data, mediaType) => putBlob(db, { data, mediaType }),
		readBlob: (hash) => {
			const blob = getBlob(db, hash);
			return blob === undefined
				? undefined
				: { data: blob.data, mediaType: blob.mediaType };
		},
		fetch: toolFetch,
		now: () => new Date(now()),
		cache: {
			get: (tool, key) => getToolCache(db, tool, key),
			set: (tool, key, value) => putToolCache(db, tool, key, value, now()),
		},
		apiKey: (tool) => providers.resolveToolApiKey(tool),
		invalidateApiKey: (tool) => providers.invalidateToolApiKey(tool),
		...(projectContext === null || projectContext.tools.length === 0
			? {}
			: {
					projectDocuments: projectDocumentReader(db, projectContext.projectId),
				}),
	};
}

function abortPromise(signal: AbortSignal): Promise<void> {
	return new Promise((resolve) => {
		if (signal.aborted) resolve();
		else signal.addEventListener("abort", () => resolve(), { once: true });
	});
}
