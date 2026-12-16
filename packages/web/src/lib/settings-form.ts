import {
	applyMergePatch,
	createMergePatch,
	type GenerationParams,
	type GenerationSettings,
	GenerationSettingsSchema,
	type JsonObject,
	type JsonValue,
	MergePatchError,
	type ReasoningLevel,
} from "@caw/core/shared";
import type { GenerateRequest } from "./chat-api.ts";
import {
	optionsDraft,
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

// An enabled tool with its options.
export type ToolForm = { name: string; options: ToolOptionsDraft };

// The editor's state. Empty text means "not set" (the provider's default).
export type SettingsForm = {
	presetId: string | undefined;
	provider: string;
	model: string;
	system: string;
	params: Record<NumberParam, string>;
	// Empty means not set.
	reasoning: ReasoningLevel | "";
	// A JSON array of strings.
	stopSequences: string;
	providerOptions: string;
	extraBody: string;
	// The enabled tools, in the order of the settings.
	tools: ToolForm[];
	maxSteps: string;
	// The settings the texts were made from (replaced when a preset is chosen).
	source: GenerationSettings;
};

export type SettingsField =
	| "presetId"
	| "provider"
	| "model"
	| "system"
	| NumberParam
	| "reasoning"
	| "stopSequences"
	| "providerOptions"
	| "extraBody"
	| "tools"
	| ToolField
	| "maxSteps";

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

function jsonText(value: JsonValue | undefined): string {
	return value === undefined ? "" : JSON.stringify(value, null, 2);
}

function numberText(value: number | undefined): string {
	return value === undefined ? "" : String(value);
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
		providerOptions: jsonText(settings.providerOptions),
		extraBody: jsonText(settings.extraBody),
		tools: Object.entries(settings.tools ?? {}).map(([name, options]) => ({
			name,
			options: optionsDraft(options),
		})),
		maxSteps: numberText(settings.maxSteps),
		source: settings,
	};
}

const FIELDS = new Set<string>([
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
	"maxSteps",
]);

function isField(value: unknown): value is SettingsField {
	return typeof value === "string" && FIELDS.has(value);
}

// The editor field a settings path belongs to.
export function fieldOf(path: readonly PropertyKey[]): SettingsField | null {
	const [first, second, third] = path;
	if (first === "tools" && typeof second === "string") {
		return typeof third === "string"
			? toolOptionField(second, third)
			: toolField(second);
	}
	const field = first === "params" ? second : first;
	return isField(field) ? field : null;
}

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

function parseJson(text: string): Parsed<JsonValue> {
	try {
		const value: JsonValue = JSON.parse(text);
		return { ok: true, value };
	} catch (error) {
		return {
			ok: false,
			error: `Invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
		};
	}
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
		addToolOptionErrors(errors, name, result.errors);
		return [];
	});
	return Object.fromEntries(entries);
}

function addToolOptionErrors(
	errors: FieldErrors,
	name: string,
	optionErrors: ToolOptionErrors,
) {
	if (optionErrors.options !== undefined) {
		errors[toolField(name)] = optionErrors.options;
	}
	for (const [key, message] of Object.entries(optionErrors.fields)) {
		errors[toolOptionField(name, key)] = message;
	}
}

// The errors of one tool's options, by option key.
export function toolOptionErrors(
	errors: FieldErrors,
	name: string,
): ToolOptionErrors {
	const prefix = `${toolField(name)}.`;
	const fields: Record<string, string> = {};
	for (const [field, message] of Object.entries(errors)) {
		if (message !== undefined && field.startsWith(prefix)) {
			fields[field.slice(prefix.length)] = message;
		}
	}
	const options = errors[toolField(name)];
	return options === undefined ? { fields } : { options, fields };
}

export function enableTool(form: SettingsForm, name: string): SettingsForm {
	if (form.tools.some((tool) => tool.name === name)) return form;
	return { ...form, tools: [...form.tools, { name, options: optionsDraft() }] };
}

export function disableTool(form: SettingsForm, name: string): SettingsForm {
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
};

export type ToolRow = {
	name: string;
	// All undefined for a tool that is not available (any more).
	description: string | undefined;
	optionsSchema: JsonObject | undefined;
	defaults: JsonObject | undefined;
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
		({ name, description, optionsSchema, defaults }) => {
			const enabled = tools.find((tool) => tool.name === name);
			return {
				name,
				description,
				optionsSchema,
				defaults,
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
		providerOptions: read(
			"providerOptions",
			form.providerOptions,
			before.providerOptions,
			original.providerOptions,
			parseJson,
		),
		extraBody: read(
			"extraBody",
			form.extraBody,
			before.extraBody,
			original.extraBody,
			parseJson,
		),
		tools: readTools(form.tools, original.tools, errors),
		maxSteps: read(
			"maxSteps",
			form.maxSteps,
			before.maxSteps,
			original.maxSteps,
			parseNumber,
		),
	};

	const result = GenerationSettingsSchema.safeParse(candidate);
	if (!result.success) {
		for (const issue of result.error.issues) {
			const field = fieldOf(issue.path);
			if (field === null || errors[field] !== undefined) continue;
			errors[field] =
				(field === "provider" || field === "model") && candidate[field] === ""
					? "Required"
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

// The `generate` member of a request carrying the changes.
export function generateRequest(patch: JsonObject): GenerateRequest {
	return isEmptyPatch(patch) ? {} : { patch };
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
