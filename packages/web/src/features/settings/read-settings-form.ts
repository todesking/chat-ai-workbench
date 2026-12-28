import {
	type GenerationSettings,
	GenerationSettingsSchema,
	type JsonObject,
	jsonEquals,
	type PrefetchUrls,
} from "@caw/shared";
import { readProviderOptions } from "./provider-options.ts";
import {
	addOptionErrors,
	type FieldErrors,
	fieldOf,
	NUMBER_PARAMS,
	NUMBER_SETTINGS,
	REQUIRED,
	type SettingsField,
	toolField,
} from "./settings-fields.ts";
import {
	formFromSettings,
	type SettingsForm,
	type ToolForm,
} from "./settings-form.ts";
import { type Parsed, parseJson, readToolOptions } from "./tool-options.ts";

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

// The values of the fields; undefined when options cannot be read.
function fieldValues({
	source: _,
	presetId = "",
	tools,
	providerOptions,
	...texts
}: SettingsForm): JsonObject | undefined {
	const provider = readProviderOptions(providerOptions);
	if (!provider.ok) return undefined;
	const toolOptions: Record<string, JsonObject> = {};
	for (const { name, options } of tools) {
		const result = readToolOptions(options);
		if (!result.ok) return undefined;
		toolOptions[name] = result.value;
	}
	return {
		...texts,
		presetId,
		providerOptions: provider.value ?? null,
		tools: toolOptions,
	};
}

// Whether an edited form has every field as `opened`, made from settings, has:
// the order of the tools and how options were typed do not matter.
export function sameFields(form: SettingsForm, opened: SettingsForm): boolean {
	const values = fieldValues(form);
	return values !== undefined && jsonEquals(values, fieldValues(opened));
}
