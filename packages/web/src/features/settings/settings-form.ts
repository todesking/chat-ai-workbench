import type {
	GenerationSettings,
	JsonValue,
	PrefetchUrls,
	ReasoningLevel,
} from "@caw/shared";
import {
	type ProviderOptionsDraft,
	providerOptionsDraft,
} from "./provider-options.ts";
import {
	NUMBER_SETTINGS,
	type NumberParam,
	type NumberTexts,
} from "./settings-fields.ts";
import { optionsDraft, type ToolOptionsDraft } from "./tool-options.ts";

export const PREFETCH_TOOL = "web_fetch";

export type PrefetchMode = "off" | PrefetchUrls["onError"];

export const PREFETCH_OPTIONS = [
	{ value: "off", label: "Off" },
	{ value: "fail", label: "Fetch, stop if a fetch fails" },
	{ value: "continue", label: "Fetch, continue if a fetch fails" },
] as const satisfies readonly { value: PrefetchMode; label: string }[];

// An enabled tool with its options.
export type ToolForm = { name: string; options: ToolOptionsDraft };

// The editor's state. Empty text means "not set" (the provider's default).
export type SettingsForm = NumberTexts & {
	presetId: string | undefined;
	provider: string;
	model: string;
	system: string;
	params: Record<NumberParam, string>;
	// Empty means not set.
	reasoning: ReasoningLevel | "";
	// A JSON array of strings.
	stopSequences: string;
	providerOptions: ProviderOptionsDraft;
	extraBody: string;
	// The enabled tools, in the order of the settings.
	tools: ToolForm[];
	prefetch: PrefetchMode;
	// Empty means the default; only used while `prefetch` is not "off".
	prefetchMaxUrls: string;
	// The settings the texts were made from (replaced when a preset is chosen).
	source: GenerationSettings;
};

function jsonText(value: JsonValue | undefined): string {
	return value === undefined ? "" : JSON.stringify(value, null, 2);
}

function numberText(value: number | undefined): string {
	return value === undefined ? "" : String(value);
}

function hasEveryNumber(texts: Partial<NumberTexts>): texts is NumberTexts {
	return NUMBER_SETTINGS.every((key) => texts[key] !== undefined);
}

function numberTexts(settings: GenerationSettings): NumberTexts {
	const texts: Partial<NumberTexts> = {};
	for (const key of NUMBER_SETTINGS) texts[key] = numberText(settings[key]);
	if (!hasEveryNumber(texts)) throw new Error("A number setting has no text");
	return texts;
}

export function formFromSettings(settings: GenerationSettings): SettingsForm {
	const params = settings.params ?? {};
	return {
		presetId: settings.presetId,
		provider: settings.provider,
		model: settings.model,
		system: settings.system ?? "",
		params: {
			temperature: numberText(params.temperature),
			topP: numberText(params.topP),
			topK: numberText(params.topK),
			maxOutputTokens: numberText(params.maxOutputTokens),
			seed: numberText(params.seed),
			presencePenalty: numberText(params.presencePenalty),
			frequencyPenalty: numberText(params.frequencyPenalty),
		},
		reasoning: params.reasoning ?? "",
		stopSequences:
			params.stopSequences === undefined
				? ""
				: JSON.stringify(params.stopSequences),
		providerOptions: providerOptionsDraft(settings.providerOptions),
		extraBody: jsonText(settings.extraBody),
		tools: toolForms(settings),
		...numberTexts(settings),
		prefetch: settings.prefetchUrls?.onError ?? "off",
		prefetchMaxUrls: numberText(settings.prefetchUrls?.maxUrls),
		source: settings,
	};
}

// The prefetch uses web_fetch, so it is shown as enabled even when the
// settings do not list it.
function toolForms(settings: GenerationSettings): ToolForm[] {
	const tools = Object.entries(settings.tools ?? {}).map(([name, options]) => ({
		name,
		options: optionsDraft(options),
	}));
	if (
		settings.prefetchUrls !== undefined &&
		!tools.some((tool) => tool.name === PREFETCH_TOOL)
	) {
		tools.push({ name: PREFETCH_TOOL, options: optionsDraft() });
	}
	return tools;
}

// Turning the prefetch on enables web_fetch; turning it off leaves it enabled.
export function setPrefetch(
	form: SettingsForm,
	prefetch: PrefetchMode,
): SettingsForm {
	const next = { ...form, prefetch };
	return prefetch === "off" ? next : enableTool(next, PREFETCH_TOOL);
}

// Whether the tool cannot be turned off because the prefetch uses it.
export function isToolLocked(form: SettingsForm, name: string): boolean {
	return form.prefetch !== "off" && name === PREFETCH_TOOL;
}

export function enableTool(form: SettingsForm, name: string): SettingsForm {
	if (form.tools.some((tool) => tool.name === name)) return form;
	return { ...form, tools: [...form.tools, { name, options: optionsDraft() }] };
}

export function disableTool(form: SettingsForm, name: string): SettingsForm {
	if (isToolLocked(form, name)) return form;
	return { ...form, tools: form.tools.filter((tool) => tool.name !== name) };
}

export function setToolOptions(
	form: SettingsForm,
	name: string,
	options: ToolOptionsDraft,
): SettingsForm {
	return {
		...form,
		tools: form.tools.map((tool) =>
			tool.name === name ? { name, options } : tool,
		),
	};
}
