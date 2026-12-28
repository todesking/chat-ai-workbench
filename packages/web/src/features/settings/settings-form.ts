import {
	applyMergePatch,
	createMergePatch,
	type GenerationParams,
	type GenerationSettings,
	GenerationSettingsSchema,
	type JsonObject,
	type JsonValue,
	MergePatchError,
	type PrefetchUrls,
	type ReasoningLevel,
} from "@caw/shared";
import type { ProviderType } from "../../api/types.ts";
import {
	type ProviderOptionsDraft,
	providerOptionsDraft,
	readProviderOptions,
} from "./provider-options.ts";
import {
	optionsDraft,
	type Parsed,
	parseJson,
	readToolOptions,
	type ToolOptionErrors,
	type ToolOptionsDraft,
} from "./tool-options.ts";

export const NUMBER_PARAMS = [
	{ key: "temperature", label: "Temperature" },
	{ key: "topP", label: "Top P" },
	{ key: "topK", label: "Top K" },
	{ key: "maxOutputTokens", label: "Max output tokens" },
	{ key: "seed", label: "Seed" },
	{ key: "presencePenalty", label: "Presence penalty" },
	{ key: "frequencyPenalty", label: "Frequency penalty" },
] as const satisfies readonly {
	key: keyof GenerationParams;
	label: string;
}[];

export type NumberParam = (typeof NUMBER_PARAMS)[number]["key"];

// The settings outside `params` that are a number or not set. To add one, list
// it here and in FIELD_OF_SETTING.
const NUMBER_SETTINGS = [
	"maxSteps",
	"elideToolResultsThreshold",
	"compactThreshold",
] as const satisfies readonly (keyof GenerationSettings)[];

type NumberTexts = Record<(typeof NUMBER_SETTINGS)[number], string>;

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

const FIXED_FIELDS = [
	"presetId",
	"provider",
	"model",
	"system",
	...NUMBER_PARAMS.map(({ key }) => key),
	"reasoning",
	"stopSequences",
	"providerOptions",
	"extraBody",
	"tools",
	...NUMBER_SETTINGS,
	"prefetchUrls",
	"prefetchMaxUrls",
] as const;

export type SettingsField =
	| (typeof FIXED_FIELDS)[number]
	| ProviderOptionField
	| ToolField;

// An option of the provider with a field of its own; the errors of
// "providerOptions" itself are about the JSON text.
type ProviderOptionField = `providerOptions.${string}`;

// The options of one tool (`tools.<name>`), or one of its options
// (`tools.<name>.<key>`).
export type ToolField = `tools.${string}`;

export function toolField(name: string): ToolField {
	return `tools.${name}`;
}

export function toolOptionField(name: string, key: string): ToolField {
	return `tools.${name}.${key}`;
}

export type FieldErrors = Partial<Record<SettingsField, string>>;

export const REQUIRED = "Required";

// The errors to show: that a required field is empty waits for the first try to
// submit, the others are told at once.
export function shownErrors(
	errors: FieldErrors,
	submitted: boolean,
): FieldErrors {
	if (submitted) return errors;
	return Object.fromEntries(
		Object.entries(errors).filter(([, error]) => error !== REQUIRED),
	);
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

const FIELDS = new Set<string>(FIXED_FIELDS);

function isField(value: unknown): value is SettingsField {
	return typeof value === "string" && FIELDS.has(value);
}

type FieldOfPath = (rest: readonly PropertyKey[]) => SettingsField | null;

// The field that edits each setting, or how to find it from the rest of the
// path; a new setting fails the type check here until it is listed.
const FIELD_OF_SETTING = {
	provider: "provider",
	model: "model",
	presetId: "presetId",
	system: "system",
	params: ([key]) => (isField(key) ? key : null),
	providerOptions: "providerOptions",
	extraBody: "extraBody",
	tools: ([name, key]) => {
		if (typeof name !== "string") return "tools";
		return typeof key === "string"
			? toolOptionField(name, key)
			: toolField(name);
	},
	maxSteps: "maxSteps",
	elideToolResultsThreshold: "elideToolResultsThreshold",
	compactThreshold: "compactThreshold",
	prefetchUrls: ([key]) =>
		key === "maxUrls" ? "prefetchMaxUrls" : "prefetchUrls",
} as const satisfies Record<
	keyof GenerationSettings,
	SettingsField | FieldOfPath
>;

function isSetting(
	value: PropertyKey | undefined,
): value is keyof GenerationSettings {
	return value !== undefined && Object.hasOwn(FIELD_OF_SETTING, value);
}

// The editor field a settings path belongs to.
export function fieldOf(path: readonly PropertyKey[]): SettingsField | null {
	const [setting, ...rest] = path;
	if (!isSetting(setting)) return null;
	const field = FIELD_OF_SETTING[setting];
	return typeof field === "function" ? field(rest) : field;
}

function parseNumber(text: string): Parsed<number> {
	const value = Number(text);
	return Number.isFinite(value)
		? { ok: true, value }
		: { ok: false, error: "Enter a number" };
}

function parseStopSequences(text: string): Parsed<string[]> {
	const json = parseJson(text);
	if (!json.ok) return json;
	const { value } = json;
	if (
		Array.isArray(value) &&
		value.every((item): item is string => typeof item === "string")
	) {
		return { ok: true, value };
	}
	return { ok: false, error: "Enter a JSON array of strings" };
}

// Untouched tools keep their options as they were; turning off every tool
// removes `tools`.
function readTools(
	tools: readonly ToolForm[],
	originalTools: Record<string, JsonObject> | undefined,
	errors: FieldErrors,
): Record<string, JsonObject> | undefined {
	const originalEntries = Object.entries(originalTools ?? {});
	const untouched =
		tools.length === originalEntries.length &&
		tools.every(
			(tool, i) =>
				tool.options.kind === "value" &&
				tool.name === originalEntries[i]?.[0] &&
				tool.options.value === originalEntries[i]?.[1],
		);
	if (untouched) return originalTools;
	if (tools.length === 0) return undefined;
	const entries = tools.flatMap(({ name, options }): [string, JsonObject][] => {
		const result = readToolOptions(options);
		if (result.ok) return [[name, result.value]];
		addOptionErrors(errors, toolField(name), result.errors);
		return [];
	});
	return Object.fromEntries(entries);
}

type OptionsField = "providerOptions" | ToolField;

function addOptionErrors(
	errors: FieldErrors,
	field: OptionsField,
	optionErrors: ToolOptionErrors,
) {
	if (optionErrors.options !== undefined) {
		errors[field] = optionErrors.options;
	}
	for (const [key, message] of Object.entries(optionErrors.fields)) {
		errors[`${field}.${key}`] = message;
	}
}

// The errors of the options at `parent`, by option key.
function optionErrorsOf(
	errors: FieldErrors,
	parent: OptionsField,
): ToolOptionErrors {
	const prefix = `${parent}.`;
	const fields: Record<string, string> = {};
	for (const [field, message] of Object.entries(errors)) {
		if (message !== undefined && field.startsWith(prefix)) {
			fields[field.slice(prefix.length)] = message;
		}
	}
	const options = errors[parent];
	return options === undefined ? { fields } : { options, fields };
}

export function toolOptionErrors(
	errors: FieldErrors,
	name: string,
): ToolOptionErrors {
	return optionErrorsOf(errors, toolField(name));
}

export function providerOptionErrors(errors: FieldErrors): ToolOptionErrors {
	return optionErrorsOf(errors, "providerOptions");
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

export type SettingsResult =
	| { ok: true; settings: GenerationSettings }
	| { ok: false; errors: FieldErrors };

// Reads the edited settings. Fields whose text was not changed keep the
// value of `form.source` as is, so an untouched form yields exactly the
// settings it was made from.
export function settingsFromForm(form: SettingsForm): SettingsResult {
	const original = form.source;
	const before = formFromSettings(original);
	const errors: FieldErrors = {};

	function read<T>(
		field: SettingsField,
		text: string,
		beforeText: string,
		originalValue: T | undefined,
		parse: (text: string) => Parsed<T>,
	): T | undefined {
		if (text === beforeText) return originalValue;
		if (text.trim() === "") return undefined;
		const parsed = parse(text.trim());
		if (parsed.ok) return parsed.value;
		errors[field] = parsed.error;
		return undefined;
	}

	const originalParams = original.params ?? {};
	const params: Record<string, unknown> = {};
	for (const { key } of NUMBER_PARAMS) {
		params[key] = read(
			key,
			form.params[key],
			before.params[key],
			originalParams[key],
			parseNumber,
		);
	}
	params.reasoning =
		form.reasoning === before.reasoning
			? originalParams.reasoning
			: form.reasoning === ""
				? undefined
				: form.reasoning;
	params.stopSequences = read(
		"stopSequences",
		form.stopSequences,
		before.stopSequences,
		originalParams.stopSequences,
		parseStopSequences,
	);
	const paramsSet = Object.values(params).some((value) => value !== undefined);
	const paramsTouched =
		form.stopSequences !== before.stopSequences ||
		form.reasoning !== before.reasoning ||
		NUMBER_PARAMS.some(({ key }) => form.params[key] !== before.params[key]);

	const numbers: Record<string, unknown> = {};
	for (const key of NUMBER_SETTINGS) {
		numbers[key] = read(
			key,
			form[key],
			before[key],
			original[key],
			parseNumber,
		);
	}

	function readPrefetch(): PrefetchUrls | undefined {
		if (
			form.prefetch === before.prefetch &&
			form.prefetchMaxUrls === before.prefetchMaxUrls
		) {
			return original.prefetchUrls;
		}
		if (form.prefetch === "off") return undefined;
		const text = form.prefetchMaxUrls.trim();
		if (text === "") return { onError: form.prefetch };
		const value = Number(text);
		if (!Number.isInteger(value) || value <= 0) {
			errors.prefetchMaxUrls = "Enter a positive whole number";
			return undefined;
		}
		return { onError: form.prefetch, maxUrls: value };
	}

	const providerOptions = readProviderOptions(form.providerOptions);
	if (!providerOptions.ok) {
		addOptionErrors(errors, "providerOptions", providerOptions.errors);
	}

	// Members left undefined count as not set.
	const candidate = {
		provider: form.provider,
		model: form.model === before.model ? original.model : form.model.trim(),
		presetId: form.presetId,
		system:
			form.system === before.system
				? original.system
				: form.system === ""
					? undefined
					: form.system,
		// Clearing every parameter removes `params` rather than leaving {}.
		params:
			paramsSet || (!paramsTouched && original.params !== undefined)
				? params
				: undefined,
		providerOptions: providerOptions.ok ? providerOptions.value : undefined,
		extraBody: read(
			"extraBody",
			form.extraBody,
			before.extraBody,
			original.extraBody,
			parseJson,
		),
		tools: readTools(form.tools, original.tools, errors),
		...numbers,
		prefetchUrls: readPrefetch(),
	};

	const result = GenerationSettingsSchema.safeParse(candidate);
	if (!result.success) {
		for (const issue of result.error.issues) {
			const field = fieldOf(issue.path);
			if (field === null) {
				// Without it, saving would be refused with no reason shown.
				errors.extraBody ??= [issue.path.join("."), issue.message]
					.filter((text) => text !== "")
					.join(": ");
				continue;
			}
			errors[field] ??=
				(field === "provider" || field === "model") && candidate[field] === ""
					? REQUIRED
					: issue.message;
		}
	}
	if (Object.keys(errors).length > 0 || !result.success) {
		return { ok: false, errors };
	}
	return { ok: true, settings: result.data };
}

function isJsonObject(value: JsonValue): value is JsonObject {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export type PatchResult =
	| { ok: true; patch: JsonObject }
	| { ok: false; errors: FieldErrors };

// The changes from `base` to `edited` as a JSON Merge Patch ({} when equal;
// a member that is no longer set becomes null).
export function settingsPatch(
	base: GenerationSettings,
	edited: GenerationSettings,
): PatchResult {
	try {
		const patch = createMergePatch(base, edited);
		return { ok: true, patch: isJsonObject(patch) ? patch : {} };
	} catch (error) {
		if (!(error instanceof MergePatchError)) throw error;
		const field = fieldOf(error.path) ?? "extraBody";
		return {
			ok: false,
			errors: {
				[field]: `${error.path.join(".")} cannot be set to null as a change`,
			},
		};
	}
}

export function isEmptyPatch(patch: JsonObject): boolean {
	return Object.keys(patch).length === 0;
}

// The base settings with the pending changes applied (the base when they do
// not give valid settings).
export function applyPatch(
	base: GenerationSettings,
	patch: JsonObject,
): GenerationSettings {
	if (isEmptyPatch(patch)) return base;
	const result = GenerationSettingsSchema.safeParse(
		applyMergePatch(base, patch),
	);
	return result.success ? result.data : base;
}
