import {
	DEFAULT_PREFETCH_MAX_URLS,
	formatIssues,
	type GenerationSettings,
	type JsonObject,
	type JsonValue,
	type MessageContent,
	type ModelContext,
	type PrefetchUrls,
	type ProjectContext,
	type SettingsIssue,
	type ToolCallPart,
	type ToolResultPart,
} from "@caw/shared";
import { isAuthenticationKeyError } from "../config/api-key.ts";
import { providerIn } from "../config/provider-in.ts";
import {
	buildModelContext,
	type ContextInputMessage,
} from "../context/build.ts";
import {
	type ContextPartReader,
	renderModelContext,
} from "../context/render.ts";
import { getBlob, putBlob } from "../db/blobs.ts";
import { getMessageGenerations } from "../db/generations.ts";
import { getMessage } from "../db/messages.ts";
import type { Generation } from "../db/schema.ts";
import { getToolCache, putToolCache } from "../db/tool-cache.ts";
import { errorMessage } from "../error-message.ts";
import { LlmConfigError } from "../llm/errors.ts";
import {
	hasHostedTool,
	hostedToolProviderTypes,
	supportsCompaction,
} from "../llm/providers.ts";
import type { LlmRequest, LoadBlob, LoadFile } from "../llm/types.ts";
import { projectDocumentReader } from "../projects/reader.ts";
import type { ToolRegistry } from "../tools/registry.ts";
import type { ToolExecutionContext } from "../tools/types.ts";
import { WEB_FETCH_TOOL_NAME } from "../tools/web-fetch/limits.ts";
import { PREFETCH_FAILED_ERROR_CODE } from "./errors.ts";
import { type GenerationOutput, newToolCallId } from "./output.ts";
import type { GenerationPlan } from "./plan.ts";
import { prefetchUrlsOf } from "./prefetch-urls.ts";
import { resolveProjectContext } from "./project-context.ts";
import type { GenerationRecorder } from "./recorder.ts";
import type { ExecutionEnvironment, Outcome } from "./types.ts";

export const DEFAULT_MAX_STEPS = 8;

// The tools a generation passes to the model and runs.
type EnabledTools = {
	registry: ToolRegistry;
	options: Record<string, JsonObject>;
	projectContext: ProjectContext | null;
};

// Item IDs and signatures are only known to the account a text was written
// with, so another provider gets the text alone.
function withoutTextMetadata(content: MessageContent): MessageContent {
	return content.map((part) =>
		part.type === "text" ? { type: "text", text: part.text } : part,
	);
}

// A tool call part and its position in the output.
type PlacedCall = { part: ToolCallPart; position: number };

function abortPromise(signal: AbortSignal): Promise<void> {
	return new Promise((resolve) => {
		if (signal.aborted) resolve();
		else signal.addEventListener("abort", () => resolve(), { once: true });
	});
}

type PrefetchFailure = { url: string; code: string; message: string };

function stringField(output: JsonValue, key: string): string | undefined {
	if (typeof output !== "object" || output === null || Array.isArray(output)) {
		return undefined;
	}
	const value = output[key];
	return typeof value === "string" ? value : undefined;
}

function withSystem(
	settings: GenerationSettings,
	system: string | undefined,
): GenerationSettings {
	if (system === settings.system) return settings;
	if (system !== undefined) return { ...settings, system };
	const { system: _system, ...rest } = settings;
	return rest;
}

// Runs one generation: the URL prefetch when the plan asks for it, then
// the LLM steps (one LLM call each, then the tool calls it made), writing to
// `output`.
export class GenerationExecution {
	readonly #env: ExecutionEnvironment;
	readonly #generation: Generation;
	readonly #plan: GenerationPlan;
	readonly #output: GenerationOutput;
	readonly #recorder: GenerationRecorder;
	readonly #signal: AbortSignal;
	readonly #loadBlob: LoadBlob;
	readonly #loadFile: LoadFile;

	constructor(
		env: ExecutionEnvironment,
		generation: Generation,
		plan: GenerationPlan,
		targets: {
			output: GenerationOutput;
			recorder: GenerationRecorder;
			signal: AbortSignal;
		},
	) {
		this.#env = env;
		this.#generation = generation;
		this.#plan = plan;
		this.#output = targets.output;
		this.#recorder = targets.recorder;
		this.#signal = targets.signal;
		this.#loadBlob = (hash) => {
			const blob = getBlob(env.db, hash);
			if (blob === undefined) {
				throw new LlmConfigError(`Blob ${hash} not found`);
			}
			return new Uint8Array(blob.data);
		};
		this.#loadFile = (part) => this.#loadBlob(part.blobHash);
	}

	async run(): Promise<Outcome> {
		const generation = this.#generation;
		const plan = this.#plan;
		const signal = this.#signal;
		// Read once, so that changes to the project do not affect a running
		// generation.
		const projectContext = plan.usesProjectContext
			? resolveProjectContext(this.#env.db, generation.conversationId)
			: null;
		// Resolved once too, so that changes to config.json do not affect a
		// running generation.
		const resolution = this.#env.tools.resolveOptions(
			plan.tools,
			this.#env.config.getConfig().tools,
		);
		const issues = [
			...(resolution.ok ? [] : resolution.issues),
			...this.#unsupportedTools(plan.tools),
		];
		const toolOptions =
			resolution.ok && issues.length === 0 ? resolution.options : undefined;
		this.#recorder.contextResolved({
			...(toolOptions !== undefined && Object.keys(toolOptions).length > 0
				? { toolOptions }
				: {}),
			...(projectContext === null ? {} : { projectContext }),
		});
		if (toolOptions === undefined) {
			return {
				status: "error",
				error: {
					code: "invalid_settings",
					message: `Invalid generation settings: ${formatIssues(issues)}`,
					details: {
						issues: issues.map((issue) => ({
							path: issue.path,
							message: issue.message,
						})),
					},
				},
			};
		}
		const projectTools = projectContext?.tools ?? [];
		const enabled: EnabledTools = {
			registry:
				projectTools.length === 0
					? this.#env.tools
					: this.#env.toolsWithProjectDocuments,
			options: {
				...toolOptions,
				...Object.fromEntries(projectTools.map((name) => [name, {}])),
			},
			projectContext,
		};
		let provider: LlmRequest["provider"];
		try {
			provider = await this.#env.providers.resolve(generation.provider);
		} catch (error) {
			if (signal.aborted) return { status: "aborted" };
			return {
				status: "error",
				error: {
					// e.g. a chatgpt provider that is not signed in.
					code: isAuthenticationKeyError(error)
						? "authentication_failed"
						: "invalid_config",
					message: errorMessage(error),
				},
			};
		}
		if (plan.prefetch !== undefined) {
			const outcome = await this.#prefetch(plan.prefetch, enabled);
			if (outcome !== undefined) return outcome;
		}
		// The tools the model may call. Without any, the context may still define
		// the tools of earlier calls (`buildModelContext`), which are never run.
		const tools = enabled.registry.llmTools(enabled.options);
		const hasAppTools = tools.some((tool) => tool.hosted === undefined);
		const findTool = (name: string) =>
			this.#env.toolsWithProjectDocuments
				.llmTools({ [name]: {} })
				.find((tool) => tool.hosted === undefined);
		const maxSteps = generation.settings.maxSteps ?? DEFAULT_MAX_STEPS;
		const input = this.#inputMessages();
		this.#output.reserveToolCallIds(input.flatMap(({ content }) => content));
		const reader = this.#partReader(input);
		// maxSteps counts the LLM calls.
		for (let index = 0; ; index++) {
			if (signal.aborted) return { status: "aborted" };
			const last = index >= maxSteps - 1;
			const context = buildModelContext({
				purpose: generation.purpose,
				provider: generation.provider,
				messages: input,
				system: generation.settings.system,
				projectContext,
				tools,
				// "none" would turn off the hosted tools too, which need no further
				// step.
				toolChoice: last && hasAppTools ? "none" : "auto",
				supportsCompaction: supportsCompaction(provider.type),
				hasHostedTool: (name) => hasHostedTool(provider.type, name),
				findTool,
				toolsInExtraBody: Object.hasOwn(
					generation.settings.extraBody ?? {},
					"tools",
				),
				output: this.#output.parts,
			});
			const rendered = renderModelContext(context, reader);
			const outputStart = this.#output.parts.length;
			const outcome = await this.#runLlmCall(context, {
				provider,
				// The snapshot of the settings keeps the settings' own system
				// prompt.
				settings: withSystem(plan.callSettings, rendered.system),
				messages: rendered.messages,
				signal,
				loadFile: this.#loadFile,
				loadBlob: this.#loadBlob,
				...(rendered.tools.length === 0
					? {}
					: { tools: rendered.tools, toolChoice: rendered.toolChoice }),
			});
			if (outcome !== undefined) return outcome;
			const calls = this.#output.parts.flatMap(
				(part, position): PlacedCall[] =>
					position >= outputStart &&
					part.type === "tool-call" &&
					part.providerExecuted !== true
						? [{ part, position }]
						: [],
			);
			// Calls are not run without enabled tools, nor after the last step (where
			// they would get no reply); unanswered calls are not sent back.
			if (calls.length === 0 || tools.length === 0 || last) {
				return { status: "complete" };
			}
			this.#recorder.closeLlmCall(this.#output, index);
			const results = await this.#runTools(index, calls, enabled);
			if (results === undefined) return { status: "aborted" };
		}
	}

	// The enabled hosted tools that the provider does not have. Leaving them out
	// silently would make a reply without a search look like one with it.
	#unsupportedTools(tools: GenerationSettings["tools"]): SettingsIssue[] {
		const type = providerIn(
			this.#env.config.getConfig(),
			this.#generation.provider,
		)?.type;
		// A provider that is gone fails when it is resolved.
		if (type === undefined) return [];
		return Object.keys(tools ?? {})
			.filter(
				(name) =>
					this.#env.tools.get(name)?.kind === "hosted" &&
					!hasHostedTool(type, name),
			)
			.map((name) => ({
				path: ["tools", name],
				message: `${name} is run by the provider, and only providers of these types have it: ${hostedToolProviderTypes(name).join(", ")} (this one is ${type})`,
			}));
	}

	// Fetches the URLs of the user message with web_fetch in a step of its
	// own, before the first LLM call. Returns the outcome when the generation
	// ends here, undefined when it goes on to the LLM.
	async #prefetch(
		prefetch: PrefetchUrls,
		enabled: EnabledTools,
	): Promise<Outcome | undefined> {
		const urls = prefetchUrlsOf(
			this.#lastUserTexts(),
			prefetch.maxUrls ?? DEFAULT_PREFETCH_MAX_URLS,
		);
		if (urls.length === 0) return undefined;
		if (this.#signal.aborted) return { status: "aborted" };
		const calls = urls.map((url): PlacedCall => {
			const part: ToolCallPart = {
				type: "tool-call",
				toolCallId: newToolCallId("app"),
				toolName: WEB_FETCH_TOOL_NAME,
				input: { url },
				origin: "app",
			};
			return { part, position: this.#output.addPart(part) };
		});
		const results = await this.#runTools(null, calls, enabled);
		if (results === undefined) return { status: "aborted" };
		if (prefetch.onError === "continue") return undefined;
		const urlOf = new Map(
			calls.map((call, i) => [call.part.toolCallId, urls[i] ?? ""]),
		);
		const failures: PrefetchFailure[] = results
			.filter((result) => result.isError)
			.map((result) => ({
				url: urlOf.get(result.toolCallId) ?? "",
				code: stringField(result.output, "error") ?? "tool_failed",
				message: stringField(result.output, "message") ?? "",
			}));
		if (failures.length === 0) return undefined;
		return {
			status: "error",
			error: {
				code: PREFETCH_FAILED_ERROR_CODE,
				message: `Failed to fetch ${failures
					.map((failure) => `${failure.url} (${failure.code})`)
					.join(", ")}`,
				details: { failures },
			},
		};
	}

	// The text parts of the last input message when it is a user message.
	#lastUserTexts(): string[] {
		const id = this.#generation.inputMessageIds.at(-1);
		const message = id === undefined ? undefined : getMessage(this.#env.db, id);
		if (message?.role !== "user") return [];
		return message.content.flatMap((part) =>
			part.type === "text" ? [part.text] : [],
		);
	}

	// Streams one LLM call into the reply. Returns the outcome when the
	// generation ends here (abort or error), undefined when the call finished.
	async #runLlmCall(
		context: ModelContext,
		request: LlmRequest,
	): Promise<Outcome | undefined> {
		const { streamLlm, now } = this.#env;
		const output = this.#output;
		const call = output.startLlmCall({ startedAt: now(), context });
		const stream = streamLlm(request);
		output.setLlmStream(call, stream);
		let finished = false;
		// The positions in the output by the adapter's part indices, which start
		// at 0 in each call.
		const positions = new Map<number, number>();
		// The recorded IDs of the calls the provider ran, by the received ones.
		const hostedCallIds = new Map<string, string>();
		for await (const event of stream) {
			switch (event.type) {
				case "part-start":
					positions.set(event.index, output.startPart(event.partType));
					break;
				case "delta": {
					const position = positions.get(event.index);
					if (position !== undefined) output.appendText(position, event.text);
					break;
				}
				case "part-end": {
					const position = positions.get(event.index);
					if (position !== undefined) {
						output.endPart(position, event.providerMetadata);
					}
					break;
				}
				case "tool-call": {
					const { toolName, input, providerMetadata, providerExecuted } = event;
					const toolCallId = output.uniqueToolCallId(event.toolCallId);
					if (providerExecuted) hostedCallIds.set(event.toolCallId, toolCallId);
					const position = output.addPart({
						type: "tool-call",
						toolCallId,
						toolName,
						input,
						...(providerMetadata === undefined ? {} : { providerMetadata }),
						...(providerExecuted ? { providerExecuted } : {}),
					});
					positions.set(event.index, position);
					break;
				}
				case "tool-result": {
					const { toolName, isError, output: result } = event;
					const toolCallId = hostedCallIds.get(event.toolCallId);
					if (toolCallId === undefined) break;
					output.addPart({
						type: "tool-result",
						toolCallId,
						toolName,
						isError,
						output: result,
						providerExecuted: true,
					});
					break;
				}
				case "compaction":
					output.addPart({
						type: "compaction",
						providerMetadata: event.providerMetadata,
					});
					break;
				case "usage":
					output.setUsage(call, event.usage, event.providerUsage);
					break;
				case "retrying":
					output.retrying(event);
					break;
				case "finish":
					output.setFinishReason(call, event.finishReason);
					finished = true;
					break;
				case "error": {
					if (event.code === "aborted") return { status: "aborted" };
					const { code, message, status, details } = event;
					return {
						status: "error",
						error: {
							code,
							message,
							...(status === undefined ? {} : { status }),
							...(details === undefined ? {} : { details }),
						},
					};
				}
			}
		}
		if (finished) {
			output.endLlmCall(call, now());
			return undefined;
		}
		if (this.#signal.aborted) return { status: "aborted" };
		return {
			status: "error",
			error: {
				code: "stream_error",
				message: "The response ended without finishing",
			},
		};
	}

	// Runs the calls of an LLM call (null: of the application) in parallel and
	// adds their results to the reply in the order of the calls. Returns the
	// results, or undefined when the generation was aborted meanwhile.
	async #runTools(
		llmCall: number | null,
		calls: readonly PlacedCall[],
		enabled: EnabledTools,
	): Promise<ToolResultPart[] | undefined> {
		const { db, now } = this.#env;
		const { registry, options, projectContext } = enabled;
		const signal = this.#signal;
		const output = this.#output;
		const ctx: ToolExecutionContext = {
			signal,
			saveBlob: (data, mediaType) => putBlob(db, { data, mediaType }),
			readBlob: (hash) => {
				const blob = getBlob(db, hash);
				return blob === undefined
					? undefined
					: { data: blob.data, mediaType: blob.mediaType };
			},
			fetch: this.#env.toolFetch,
			now: () => new Date(now()),
			cache: {
				get: (tool, key) => getToolCache(db, tool, key),
				set: (tool, key, value) => putToolCache(db, tool, key, value, now()),
			},
			apiKey: (tool) => this.#env.providers.resolveToolApiKey(tool),
			invalidateApiKey: (tool) =>
				this.#env.providers.invalidateToolApiKey(tool),
			...(projectContext === null || projectContext.tools.length === 0
				? {}
				: {
						projectDocuments: projectDocumentReader(
							db,
							projectContext.projectId,
						),
					}),
		};
		const runs = calls.map(({ part, position }) => ({
			part,
			seq: output.startToolRun({
				call: llmCall,
				toolCallId: part.toolCallId,
				toolName: part.toolName,
				callPart: position,
				startedAt: now(),
			}),
		}));
		const running = Promise.all(
			runs.map(async ({ part, seq }) => {
				const result = await registry.execute(
					{ toolName: part.toolName, input: part.input },
					options,
					ctx,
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
			};
			output.updateToolRun(seq, { resultPart: output.addPart(part) });
			parts.push(part);
		});
		return parts;
	}

	// The input messages that still exist.
	#inputMessages(): ContextInputMessage[] {
		const { db } = this.#env;
		const messages = this.#generation.inputMessageIds.flatMap((id) => {
			const message = getMessage(db, id);
			return message === undefined ? [] : [message];
		});
		const providers = new Map(
			getMessageGenerations(
				db,
				messages.flatMap(({ generationId }) => generationId ?? []),
			).map((generation) => [generation.id, generation.provider]),
		);
		return messages.map(({ id, role, content, generationId }) => {
			const provider = providers.get(generationId ?? "") ?? null;
			return {
				id,
				role,
				content:
					provider === null || provider === this.#generation.provider
						? content
						: withoutTextMetadata(content),
				provider,
			};
		});
	}

	#partReader(input: readonly ContextInputMessage[]): ContextPartReader {
		const contents = new Map(input.map((message) => [message.id, message]));
		return {
			messagePart: (id, index) => contents.get(id)?.content[index],
			outputPart: (index) => {
				const part = this.#output.parts[index];
				return part === undefined ? undefined : structuredClone(part);
			},
		};
	}
}
