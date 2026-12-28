import type { GenerationParams, GenerationSettings } from "@caw/shared";
import type { ToolOptionErrors } from "./tool-options.ts";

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
export const NUMBER_SETTINGS = [
	"maxSteps",
	"elideToolResultsThreshold",
	"compactThreshold",
] as const satisfies readonly (keyof GenerationSettings)[];

export type NumberTexts = Record<(typeof NUMBER_SETTINGS)[number], string>;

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

type OptionsField = "providerOptions" | ToolField;

export function addOptionErrors(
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
