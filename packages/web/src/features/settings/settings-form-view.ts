import type { GenerationParams, JsonObject, ReasoningLevel } from "@caw/shared";
import type { ProviderType } from "../../api/types.ts";
import type { SettingsForm, ToolForm } from "./settings-form.ts";
import { optionsDraft, type ToolOptionsDraft } from "./tool-options.ts";

export const REASONING_OPTIONS = [
	{ value: "provider-default", label: "Provider default" },
	{ value: "none", label: "None" },
	{ value: "minimal", label: "Minimal" },
	{ value: "low", label: "Low" },
	{ value: "medium", label: "Medium" },
	{ value: "high", label: "High" },
	{ value: "xhigh", label: "Extra high" },
	{ value: "max", label: "Max" },
] as const satisfies readonly { value: ReasoningLevel; label: string }[];

// The levels to choose from: those the model takes (every one when it is not
// known), with the current one even when the model does not list it.
export function reasoningChoices(
	current: ReasoningLevel | "",
	modelLevels: readonly ReasoningLevel[] | undefined,
) {
	const listed = (level: ReasoningLevel) =>
		modelLevels === undefined ||
		level === "provider-default" ||
		modelLevels.includes(level);
	return {
		options: REASONING_OPTIONS.filter(
			({ value }) => value === current || listed(value),
		),
		unlisted: current !== "" && !listed(current),
	};
}

export type ParamKey = keyof GenerationParams;

function isParamSet(form: SettingsForm, key: ParamKey): boolean {
	const text =
		key === "reasoning" || key === "stopSequences"
			? form[key]
			: form.params[key];
	return text.trim() !== "";
}

// Whether to show a field: one the provider has no use for ("unsent") is
// hidden once it is not set.
type FieldState = "sent" | "unsent" | "hidden";

// `supported` is undefined when the provider does not tell what it takes.
export function paramState(
	form: SettingsForm,
	key: ParamKey,
	supported: readonly ParamKey[] | undefined,
): FieldState {
	if (supported === undefined || supported.includes(key)) return "sent";
	return isParamSet(form, key) ? "unsent" : "hidden";
}

// `provider` is undefined while it is not known what the provider supports.
export function compactThresholdState(
	form: SettingsForm,
	provider: { supportsCompaction?: boolean | undefined } | undefined,
): FieldState {
	if (provider === undefined || provider.supportsCompaction) return "sent";
	return form.compactThreshold.trim() === "" ? "hidden" : "unsent";
}

// A request with one web search takes about 8,000 to 12,000 input tokens, and
// with a threshold below that the provider repeats "search, compact" within one
// reply. No repeat was seen at 20,000.
export const MIN_SAFE_COMPACT_THRESHOLD = 20_000;

export function isCompactThresholdLow(text: string): boolean {
	const value = Number(text);
	return (
		Number.isInteger(value) && value > 0 && value < MIN_SAFE_COMPACT_THRESHOLD
	);
}

// Marks what only some providers can use.
export const PROVIDER_SPECIFIC = "Provider-specific";

export type ToolInfo = {
	name: string;
	description: string;
	optionsSchema: JsonObject;
	// The default options of config.json.
	defaults: JsonObject;
	// For a tool the provider runs: the provider types that have it.
	providerTypes?: readonly ProviderType[] | undefined;
};

export type ToolRow = {
	name: string;
	// All undefined for a tool that is not available (any more).
	description: string | undefined;
	optionsSchema: JsonObject | undefined;
	defaults: JsonObject | undefined;
	// Also undefined for a tool any provider can use.
	providerTypes: readonly ProviderType[] | undefined;
	enabled: boolean;
	options: ToolOptionsDraft;
};

// The available tools, followed by the enabled tools that are not available
// so that they can be turned off.
export function toolRows(
	available: readonly ToolInfo[],
	tools: readonly ToolForm[],
): ToolRow[] {
	const rows: ToolRow[] = available.map(
		({ name, description, optionsSchema, defaults, providerTypes }) => {
			const enabled = tools.find((tool) => tool.name === name);
			return {
				name,
				description,
				optionsSchema,
				defaults,
				providerTypes,
				enabled: enabled !== undefined,
				options: enabled?.options ?? optionsDraft(),
			};
		},
	);
	for (const { name, options } of tools) {
		if (available.some((tool) => tool.name === name)) continue;
		rows.push({
			name,
			description: undefined,
			optionsSchema: undefined,
			defaults: undefined,
			providerTypes: undefined,
			enabled: true,
			options,
		});
	}
	return rows;
}
