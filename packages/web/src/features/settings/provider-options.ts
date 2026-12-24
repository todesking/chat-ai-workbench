import {
	GenerationSettingsSchema,
	type JsonObject,
	JsonObjectSchema,
	jsonEquals,
} from "@caw/shared";
import {
	type OptionField,
	optionFields,
	optionText,
	type Parsed,
	parseJson,
	readToolOptions,
	roundTrips,
	type ToolOptionErrors,
} from "./tool-options.ts";

// Editing `providerOptions` as a field per option the provider declares, and
// as JSON text for everything the fields do not hold.

export type ProviderOptions = Record<string, JsonObject>;

// The options a provider declares (`options` of `GET /api/providers`): the
// JSON Schema of `providerOptions[namespace]`.
export type OptionsSpec = { namespace: string; schema: JsonObject };

// The API client types JSON in a way of its own, so the schema is parsed.
export function optionsSpec(
	options: { namespace: string; schema: unknown } | undefined,
): OptionsSpec | undefined {
	const schema = JsonObjectSchema.safeParse(options?.schema);
	return options === undefined || !schema.success
		? undefined
		: { namespace: options.namespace, schema: schema.data };
}

export type ProviderOptionsDraft =
	// Not edited.
	| { kind: "value"; value: ProviderOptions | undefined }
	| {
			kind: "edited";
			// What the fields were made from.
			spec: OptionsSpec | undefined;
			// The text of each field; empty means not set.
			values: Readonly<Record<string, string>>;
			json: string;
	  };

export type ProviderOptionsView = {
	spec: OptionsSpec | undefined;
	fields: readonly OptionField[];
	values: Readonly<Record<string, string>>;
	json: string;
	// The fields are those of the provider chosen before, whose values cannot
	// be moved while there are errors.
	stale: boolean;
};

export function providerOptionsDraft(
	value: ProviderOptions | undefined,
): ProviderOptionsDraft {
	return { kind: "value", value };
}

function fieldsOf(spec: OptionsSpec | undefined): readonly OptionField[] {
	return optionFields(spec?.schema) ?? [];
}

function setKeys(values: Readonly<Record<string, string>>): string[] {
	return Object.keys(values).filter((key) => values[key]?.trim() !== "");
}

function split(
	value: ProviderOptions | undefined,
	spec: OptionsSpec | undefined,
): ProviderOptionsView {
	const fields = fieldsOf(spec);
	const values: Record<string, string> = {};
	const rest = Object.entries(value ?? {}).flatMap(
		([namespace, options]): [string, JsonObject][] => {
			if (namespace !== spec?.namespace) return [[namespace, options]];
			const left = Object.entries(options).filter(([key, option]) => {
				const field = fields.find((f) => f.key === key);
				if (field === undefined || !roundTrips(field, option)) return true;
				values[key] = optionText(option);
				return false;
			});
			const emptied = left.length === 0 && Object.keys(options).length > 0;
			return emptied ? [] : [[namespace, Object.fromEntries(left)]];
		},
	);
	const emptied = rest.length === 0 && Object.keys(values).length > 0;
	return {
		spec,
		fields,
		values,
		json:
			value === undefined || emptied
				? ""
				: JSON.stringify(Object.fromEntries(rest), null, 2),
		stale: false,
	};
}

// How a draft is edited for a provider declaring `spec`.
export function providerOptionsView(
	draft: ProviderOptionsDraft,
	spec: OptionsSpec | undefined,
): ProviderOptionsView {
	if (draft.kind === "value") return split(draft.value, spec);
	const { values, json } = draft;
	const own = { spec: draft.spec, fields: fieldsOf(draft.spec), values, json };
	if (jsonEquals(draft.spec, spec)) return { ...own, stale: false };
	const read = readProviderOptions(draft);
	if (read.ok) return split(read.value, spec);
	return setKeys(values).length === 0
		? { spec, fields: fieldsOf(spec), values: {}, json, stale: false }
		: { ...own, stale: true };
}

export function editProviderOption(
	view: ProviderOptionsView,
	key: string,
	text: string,
): ProviderOptionsDraft {
	const { spec, values, json } = view;
	return { kind: "edited", spec, values: { ...values, [key]: text }, json };
}

export function editProviderOptionsJson(
	view: ProviderOptionsView,
	json: string,
): ProviderOptionsDraft {
	const { spec, values } = view;
	return { kind: "edited", spec, values, json };
}

function parseProviderOptions(
	text: string,
): Parsed<ProviderOptions | undefined> {
	if (text.trim() === "") return { ok: true, value: undefined };
	const json = parseJson(text.trim());
	if (!json.ok) return json;
	const result = GenerationSettingsSchema.shape.providerOptions.safeParse(
		json.value,
	);
	return result.success
		? { ok: true, value: result.data }
		: {
				ok: false,
				error: result.error.issues[0]?.message ?? "Invalid provider options",
			};
}

// The `providerOptions` a draft gives; `errors.options` is about the JSON text.
export function readProviderOptions(
	draft: ProviderOptionsDraft,
):
	| { ok: true; value: ProviderOptions | undefined }
	| { ok: false; errors: ToolOptionErrors } {
	if (draft.kind === "value") return { ok: true, value: draft.value };
	const { spec, values } = draft;
	const own = readToolOptions({
		kind: "fields",
		fields: fieldsOf(spec),
		values,
	});
	const rest = parseProviderOptions(draft.json);
	const fields = own.ok ? {} : own.errors.fields;
	if (!rest.ok) return { ok: false, errors: { options: rest.error, fields } };
	const inJson = spec === undefined ? undefined : rest.value?.[spec.namespace];
	const twice = setKeys(values).filter((key) =>
		Object.hasOwn(inJson ?? {}, key),
	);
	if (twice.length > 0) {
		return {
			ok: false,
			errors: {
				options: `Set both here and in the fields above: ${twice.join(", ")}`,
				fields,
			},
		};
	}
	if (!own.ok) return own;
	if (spec === undefined || Object.keys(own.value).length === 0) return rest;
	return {
		ok: true,
		value: { ...rest.value, [spec.namespace]: { ...inJson, ...own.value } },
	};
}
