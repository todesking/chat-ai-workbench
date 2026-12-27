import { createAnthropic } from "@ai-sdk/anthropic";
import type { JsonValue } from "@caw/shared";
import * as z from "zod";
import { isJsonObject } from "../messages.ts";
import type { RemoteModel } from "../models.ts";
import {
	MAX_MODEL_PAGES,
	type ProviderCall,
	type ProviderCallSettings,
	type ProviderDriver,
	sdkSettings,
} from "./driver.ts";

const AnthropicModelsSchema = z.looseObject({
	data: z.array(
		z.looseObject({ id: z.string(), display_name: z.string().optional() }),
	),
	has_more: z.boolean().optional(),
	last_id: z.string().nullish(),
});

// The models that reject a thinking block sent back after the system prompt,
// the tools or a message before it has changed.
const PREFIX_CHECKED_MODEL =
	/^claude-(?:(?:fable|mythos)-5-[12]|(?:opus|sonnet)-5-[56]|haiku-5-5)(?!\d)/;

// The models that reject `thinking: disabled`, and `between_tools` too. The
// SDK knows only some of them.
const ALWAYS_THINKING_MODEL =
	/^claude-(?:(?:fable|mythos)-5(?:-[12])?|mythos-preview|opus-5-[56]|sonnet-5-6)(?!-?\d(?!\d{7}))/;

const THINKING_ON: JsonValue[] = ["adaptive", "enabled"];
const THINKING_OFF: JsonValue[] = ["disabled", "between_tools"];

function turnsThinkingOff(thinking: JsonValue | undefined): boolean {
	return (
		thinking !== undefined &&
		isJsonObject(thinking) &&
		thinking.type !== undefined &&
		THINKING_OFF.includes(thinking.type)
	);
}

// Takes the threshold compaction out of the edits and keeps the others. Returns
// an invalid value as it is, for the SDK to report, and undefined when no edit
// is left.
function withoutCompactionEdit(
	contextManagement: JsonValue | undefined,
): JsonValue | undefined {
	if (
		contextManagement === undefined ||
		!isJsonObject(contextManagement) ||
		!Array.isArray(contextManagement.edits)
	) {
		return contextManagement;
	}
	const edits = contextManagement.edits.filter(
		(edit) => !isJsonObject(edit) || edit.type !== "compact_20260112",
	);
	if (edits.length === contextManagement.edits.length) return contextManagement;
	return edits.length === 0 ? undefined : { ...contextManagement, edits };
}

// Takes out both kinds of compaction: `compaction`, which asks for a summary
// right away, and the threshold one among the context management edits.
function withoutCompaction(call: ProviderCall): ProviderCall {
	const { compaction, contextManagement, ...rest } =
		call.providerOptions?.anthropic ?? {};
	const kept = withoutCompactionEdit(contextManagement);
	if (compaction === undefined && kept === contextManagement) return call;
	return {
		...call,
		providerOptions: {
			...call.providerOptions,
			anthropic:
				kept === undefined ? rest : { ...rest, contextManagement: kept },
		},
	};
}

// Asks for as little thinking as possible instead of none. With `effort` set,
// the SDK does not turn reasoning "none" into `disabled`.
function withLeastThinking(call: ProviderCall): ProviderCall {
	const options = call.providerOptions?.anthropic ?? {};
	const { thinking, ...rest } = options;
	const disabled =
		thinking !== undefined &&
		isJsonObject(thinking) &&
		thinking.type === "disabled";
	if (
		!disabled &&
		(call.params?.reasoning !== "none" || turnsThinkingOff(thinking))
	) {
		return call;
	}
	return {
		...call,
		providerOptions: {
			...call.providerOptions,
			anthropic: { effort: "low", ...(disabled ? rest : options) },
		},
	};
}

// The conversation's settings may change between replies, so the API is told
// to drop the thinking blocks this invalidates instead of failing. That takes
// thinking to be on; otherwise no thinking is sent back.
function withThinking(
	given: ProviderCall,
	{ model, extraBody }: ProviderCallSettings,
): ProviderCall {
	const offInBody = turnsThinkingOff(extraBody?.thinking);
	const alwaysThinks = !offInBody && ALWAYS_THINKING_MODEL.test(model);
	const call = alwaysThinks ? withLeastThinking(given) : given;
	if (!PREFIX_CHECKED_MODEL.test(model)) return call;
	const options = call.providerOptions?.anthropic ?? {};
	const reasoning = call.params?.reasoning;
	if (
		(reasoning === "none" && !alwaysThinks) ||
		turnsThinkingOff(options.thinking) ||
		offInBody
	) {
		return {
			...call,
			providerOptions: {
				...call.providerOptions,
				anthropic: { sendReasoning: false, ...options },
			},
		};
	}
	const thinking = options.thinking ?? {};
	// Invalid values are left for the SDK to report.
	if (
		options.thinking === null ||
		!isJsonObject(thinking) ||
		(thinking.type !== undefined && !THINKING_ON.includes(thinking.type))
	) {
		return call;
	}
	const { budgetTokens: _, ...rest } = thinking;
	// The SDK asks for summaries along with a reasoning level, but only when
	// `thinking` is not set.
	const summarized =
		options.thinking === undefined &&
		options.effort === undefined &&
		reasoning !== undefined &&
		reasoning !== "provider-default";
	return {
		...call,
		providerOptions: {
			...call.providerOptions,
			anthropic: {
				...options,
				thinking: {
					...(summarized ? { display: "summarized" } : {}),
					blockBinding: { prefixMismatchBehavior: "drop_block" },
					...rest,
					type: "adaptive",
				},
			},
		},
	};
}

function prepareAnthropicCall(
	call: ProviderCall,
	settings: ProviderCallSettings,
): ProviderCall {
	return withThinking(
		settings.disableCompaction ? withoutCompaction(call) : call,
		settings,
	);
}

export const anthropicDriver: ProviderDriver = {
	defaultBaseURL: "https://api.anthropic.com/v1",
	apiKeyHeader: "x-api-key",
	createModel: (provider, modelId, fetch) =>
		createAnthropic(sdkSettings(provider, fetch))(modelId),
	async listRemoteModels(client) {
		const models: RemoteModel[] = [];
		let after: string | undefined;
		for (let page = 0; page < MAX_MODEL_PAGES; page++) {
			const params = new URLSearchParams({ limit: "1000" });
			if (after !== undefined) params.set("after_id", after);
			const body = await client.getJson(
				`/models?${params}`,
				AnthropicModelsSchema,
				{ "anthropic-version": "2023-06-01" },
			);
			for (const model of body.data) {
				models.push({
					id: model.id,
					...(model.display_name === undefined
						? {}
						: { displayName: model.display_name }),
				});
			}
			if (!body.has_more || body.last_id == null) break;
			after = body.last_id;
		}
		return models;
	},
	prepareCall: prepareAnthropicCall,
};
