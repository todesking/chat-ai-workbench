import type { GenerationSettings, MessageContent } from "@caw/shared";
import { isAuthenticationKeyError } from "../config/api-key.ts";
import {
	buildModelContext,
	type ContextInputMessage,
} from "../context/build.ts";
import {
	type ContextPartReader,
	renderModelContext,
} from "../context/render.ts";
import { getBlob } from "../db/blobs.ts";
import { getMessageGenerations } from "../db/generations.ts";
import { getMessage } from "../db/messages.ts";
import type { Generation } from "../db/schema.ts";
import { errorMessage } from "../error-message.ts";
import { LlmConfigError } from "../llm/errors.ts";
import { hasHostedTool, supportsCompaction } from "../llm/providers.ts";
import type { LlmRequest, LoadBlob, LoadFile } from "../llm/types.ts";
import { type SourcesById, sourcesById } from "./cited-sources.ts";
import { startElision } from "./elision.ts";
import { resolveEnabledTools } from "./enabled-tools.ts";
import { runLlmCall } from "./llm-call.ts";
import type { GenerationOutput } from "./output.ts";
import type { GenerationPlan } from "./plan.ts";
import { prefetch } from "./prefetch.ts";
import { resolveProjectContext } from "./project-context.ts";
import type { GenerationRecorder } from "./recorder.ts";
import { type PlacedCall, runTools, type ToolRunTargets } from "./tool-runs.ts";
import type { ExecutionEnvironment, Outcome } from "./types.ts";

export const DEFAULT_MAX_STEPS = 8;

type InputMessage = ContextInputMessage & { generationId: string | null };

// Item IDs and signatures are only known to the account a text was written
// with, so another provider gets the text alone.
function withoutTextMetadata(content: MessageContent): MessageContent {
	return content.map((part) =>
		part.type === "text" ? { type: "text", text: part.text } : part,
	);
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
		const resolution = resolveEnabledTools(
			this.#env,
			generation.provider,
			plan.tools,
			projectContext,
		);
		this.#recorder.contextResolved({
			...(resolution.ok && Object.keys(resolution.toolOptions).length > 0
				? { toolOptions: resolution.toolOptions }
				: {}),
			...(projectContext === null ? {} : { projectContext }),
		});
		if (!resolution.ok) return { status: "error", error: resolution.error };
		const { enabled } = resolution;
		const toolTargets: ToolRunTargets = {
			env: this.#env,
			enabled,
			output: this.#output,
			signal,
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
		const input = this.#inputMessages();
		const inputParts = input.flatMap(({ content }) => content);
		this.#output.reserveInputIds(inputParts);
		// A title cites nothing.
		const inputSources: SourcesById =
			generation.purpose === "reply" ? sourcesById(inputParts) : new Map();
		if (plan.prefetch !== undefined) {
			const outcome = await prefetch(plan.prefetch, generation, toolTargets);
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
		const givesSources = (name: string) => {
			const tool = enabled.registry.get(name);
			return tool?.kind === "app" && tool.givesSources;
		};
		const maxSteps = generation.settings.maxSteps ?? DEFAULT_MAX_STEPS;
		const reader = this.#partReader(input);
		const threshold = plan.elideToolResultsThreshold;
		const elide =
			threshold === undefined
				? undefined
				: await startElision(this.#env.db, {
						threshold,
						messages: input,
						reader,
					});
		// maxSteps counts the LLM calls.
		for (let index = 0; ; index++) {
			if (signal.aborted) return { status: "aborted" };
			const last = index >= maxSteps - 1;
			const built = buildModelContext({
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
				givesSources,
				toolsInExtraBody: Object.hasOwn(
					generation.settings.extraBody ?? {},
					"tools",
				),
				output: this.#output.parts,
			});
			const context = elide === undefined ? built : elide(built);
			const rendered = renderModelContext(context, reader);
			const outputStart = this.#output.parts.length;
			const request: LlmRequest = {
				provider,
				// The snapshot of the settings keeps the settings' own system
				// prompt.
				settings: withSystem(generation.settings, rendered.system),
				disableCompaction: plan.disableCompaction,
				messages: rendered.messages,
				signal,
				loadFile: this.#loadFile,
				loadBlob: this.#loadBlob,
				...(rendered.tools.length === 0
					? {}
					: { tools: rendered.tools, toolChoice: rendered.toolChoice }),
			};
			const outcome = await runLlmCall(
				this.#env,
				this.#output,
				context,
				request,
				inputSources,
			);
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
			const results = await runTools(toolTargets, index, calls);
			if (results === undefined) return { status: "aborted" };
		}
	}

	// The input messages that still exist.
	#inputMessages(): InputMessage[] {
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
				generationId,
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
