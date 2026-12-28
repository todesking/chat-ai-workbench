import { type JsonObject, type JsonValue, jsonEquals } from "@caw/shared";

// Editing a tool's options with a form made from their JSON Schema (the
// `optionsSchema` of `GET /api/tools`), or as JSON text when the form cannot
// hold them.

export type OptionType = "integer" | "number" | "string" | "boolean";

export type OptionField = {
	key: string;
	type: OptionType;
	// The values a string option may take.
	choices: readonly string[] | undefined;
	description: string | undefined;
	default: JsonValue | undefined;
	minimum: number | undefined;
	exclusiveMinimum: number | undefined;
	maximum: number | undefined;
	exclusiveMaximum: number | undefined;
};

const OPTION_TYPES: readonly OptionType[] = [
	"integer",
	"number",
	"string",
	"boolean",
];

// Keywords whose meaning the form cannot follow.
const UNSUPPORTED_KEYWORDS = [
	"anyOf",
	"oneOf",
	"allOf",
	"not",
	"const",
	"$ref",
	"if",
	"patternProperties",
];

function isObject(value: JsonValue | undefined): value is JsonObject {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optionType(value: JsonValue | undefined): OptionType | undefined {
	return OPTION_TYPES.find((type) => type === value);
}

function numberOf(value: JsonValue | undefined): number | undefined {
	return typeof value === "number" ? value : undefined;
}

function hasUnsupportedKeyword(schema: JsonObject): boolean {
	return UNSUPPORTED_KEYWORDS.some((keyword) => Object.hasOwn(schema, keyword));
}

function optionField(key: string, schema: JsonValue): OptionField | null {
	if (!isObject(schema) || hasUnsupportedKeyword(schema)) return null;
	const type = optionType(schema.type);
	if (type === undefined) return null;
	let choices: string[] | undefined;
	if (schema.enum !== undefined) {
		const values = schema.enum;
		if (type !== "string" || !Array.isArray(values)) return null;
		choices = values.flatMap((value) =>
			typeof value === "string" ? [value] : [],
		);
		if (choices.length !== values.length) return null;
	}
	return {
		key,
		type,
		choices,
		description:
			typeof schema.description === "string" ? schema.description : undefined,
		default: schema.default,
		minimum: numberOf(schema.minimum),
		exclusiveMinimum: numberOf(schema.exclusiveMinimum),
		maximum: numberOf(schema.maximum),
		exclusiveMaximum: numberOf(schema.exclusiveMaximum),
	};
}

// The fields of a schema the form can edit: an object whose properties are
// all integers, numbers, strings (with or without `enum`) or booleans.
// Null for any other schema.
export function optionFields(
	schema: JsonValue | undefined,
): OptionField[] | null {
	if (!isObject(schema) || hasUnsupportedKeyword(schema)) return null;
	if (schema.type !== "object" || !isObject(schema.properties)) return null;
	const fields: OptionField[] = [];
	for (const [key, property] of Object.entries(schema.properties)) {
		const field = optionField(key, property);
		if (field === null) return null;
		fields.push(field);
	}
	return fields;
}

// Whether the field's text can show the value as it is.
function fits(field: OptionField, value: JsonValue): boolean {
	switch (field.type) {
		case "integer":
		case "number":
			return typeof value === "number";
		case "string":
			return (
				typeof value === "string" &&
				(field.choices === undefined || field.choices.includes(value))
			);
		case "boolean":
			return typeof value === "boolean";
	}
}

// Whether the field's text gives the value back. Unlike `fits`, false for what
// the field shows but would not take, such as an empty string.
export function roundTrips(field: OptionField, value: JsonValue): boolean {
	const text = optionText(value);
	if (!fits(field, value) || text.trim() === "") return false;
	const parsed = parseOption(field, text);
	return parsed.ok && parsed.value === value;
}

// The text of a field for a value (empty when not set).
export function optionText(value: JsonValue | undefined): string {
	if (value === undefined) return "";
	return typeof value === "string" ? value : JSON.stringify(value);
}

// The options as JSON text (empty for {}).
export function optionsJsonText(options: JsonObject): string {
	return Object.keys(options).length === 0
		? ""
		: JSON.stringify(options, null, 2);
}

// One tool's options while they are edited.
export type ToolOptionsDraft =
	// Not edited: shown as fields or as JSON, whichever can hold them.
	| { kind: "value"; value: JsonObject }
	| { kind: "json"; text: string }
	// The text of each field; empty means not set.
	| {
			kind: "fields";
			fields: readonly OptionField[];
			values: Readonly<Record<string, string>>;
	  };

export function optionsDraft(value: JsonObject = {}): ToolOptionsDraft {
	return { kind: "value", value };
}

export type ToolOptionsView =
	| { kind: "json"; text: string }
	| {
			kind: "fields";
			fields: readonly OptionField[];
			values: Readonly<Record<string, string>>;
	  };

// How a draft is edited: as fields when the schema allows it and the
// options set only keys of the schema, with values of their types; as JSON
// otherwise (or without a schema).
export function toolOptionsView(
	draft: ToolOptionsDraft,
	schema: JsonValue | undefined,
): ToolOptionsView {
	if (draft.kind !== "value") return draft;
	const { value } = draft;
	const fields = optionFields(schema);
	const fitting =
		fields !== null &&
		Object.entries(value).every(([key, option]) => {
			const field = fields.find((f) => f.key === key);
			return field !== undefined && fits(field, option);
		});
	if (!fitting) return { kind: "json", text: optionsJsonText(value) };
	return {
		kind: "fields",
		fields,
		values: Object.fromEntries(
			fields.map((field) => [field.key, optionText(value[field.key])]),
		),
	};
}

export function editOptionsJson(text: string): ToolOptionsDraft {
	return { kind: "json", text };
}

export function editOptionField(
	view: Extract<ToolOptionsView, { kind: "fields" }>,
	key: string,
	text: string,
): ToolOptionsDraft {
	return {
		kind: "fields",
		fields: view.fields,
		values: { ...view.values, [key]: text },
	};
}

export type ToolOptionErrors = {
	// About the options as a whole (or the JSON text).
	options?: string;
	// By option key.
	fields: Record<string, string>;
};

export type ToolOptionsResult =
	| { ok: true; value: JsonObject }
	| { ok: false; errors: ToolOptionErrors };

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

function parseOption(field: OptionField, text: string): Parsed<JsonValue> {
	switch (field.type) {
		case "integer":
		case "number": {
			const value = Number(text.trim());
			if (!Number.isFinite(value))
				return { ok: false, error: "Enter a number" };
			if (field.type === "integer" && !Number.isInteger(value)) {
				return { ok: false, error: "Enter a whole number" };
			}
			return { ok: true, value };
		}
		case "boolean":
			if (text === "true") return { ok: true, value: true };
			if (text === "false") return { ok: true, value: false };
			return { ok: false, error: "Choose true or false" };
		case "string":
			return { ok: true, value: text };
	}
}

export function parseJson(text: string): Parsed<JsonValue> {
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

function parseJsonObject(text: string): Parsed<JsonObject> {
	const json = parseJson(text);
	if (!json.ok) return json;
	return isObject(json.value)
		? { ok: true, value: json.value }
		: { ok: false, error: "Enter a JSON object" };
}

// The options a draft gives. Fields left empty are not set.
export function readToolOptions(draft: ToolOptionsDraft): ToolOptionsResult {
	switch (draft.kind) {
		case "value":
			return { ok: true, value: draft.value };
		case "json": {
			const text = draft.text.trim();
			if (text === "") return { ok: true, value: {} };
			const parsed = parseJsonObject(text);
			return parsed.ok
				? parsed
				: { ok: false, errors: { options: parsed.error, fields: {} } };
		}
		case "fields": {
			const value: JsonObject = {};
			const fields: Record<string, string> = {};
			for (const field of draft.fields) {
				const text = draft.values[field.key] ?? "";
				if (text.trim() === "") continue;
				const parsed = parseOption(field, text);
				if (parsed.ok) value[field.key] = parsed.value;
				else fields[field.key] = parsed.error;
			}
			return Object.keys(fields).length === 0
				? { ok: true, value }
				: { ok: false, errors: { fields } };
		}
	}
}

// How an edited draft compares with the form of the saved options: the same
// text, another text that gives the same options, or other options.
export function compareWithSaved(
	draft: ToolOptionsDraft,
	saved: JsonObject,
	schema: JsonValue | undefined,
): "same" | "equal" | "changed" {
	const before = toolOptionsView(optionsDraft(saved), schema);
	if (JSON.stringify(draft) === JSON.stringify(before)) return "same";
	const from = readToolOptions(before);
	const to = readToolOptions(draft);
	return from.ok && to.ok && jsonEquals(from.value, to.value)
		? "equal"
		: "changed";
}

// The value shown when a field is not set: `defaults` (such as those of the
// configuration) before the schema's default.
export function optionDefault(
	field: OptionField,
	defaults?: JsonObject,
): JsonValue | undefined {
	if (defaults !== undefined && Object.hasOwn(defaults, field.key)) {
		return defaults[field.key];
	}
	return field.default;
}

// The accepted range of a number, such as "1 to 50" or "at least 0".
export function optionRange(field: OptionField): string | undefined {
	const huge = (value: number | undefined) =>
		value !== undefined && Math.abs(value) >= Number.MAX_SAFE_INTEGER;
	const low =
		field.minimum !== undefined && !huge(field.minimum)
			? { value: field.minimum, exclusive: false }
			: field.exclusiveMinimum !== undefined && !huge(field.exclusiveMinimum)
				? { value: field.exclusiveMinimum, exclusive: true }
				: undefined;
	const high =
		field.maximum !== undefined && !huge(field.maximum)
			? { value: field.maximum, exclusive: false }
			: field.exclusiveMaximum !== undefined && !huge(field.exclusiveMaximum)
				? { value: field.exclusiveMaximum, exclusive: true }
				: undefined;
	if (low !== undefined && high !== undefined) {
		if (!low.exclusive && !high.exclusive)
			return `${low.value} to ${high.value}`;
	}
	const parts: string[] = [];
	if (low !== undefined) {
		parts.push(`${low.exclusive ? "more than" : "at least"} ${low.value}`);
	}
	if (high !== undefined) {
		parts.push(`${high.exclusive ? "less than" : "at most"} ${high.value}`);
	}
	return parts.length === 0 ? undefined : parts.join(", ");
}

// The text under a field: its description and range.
export function optionHint(field: OptionField): string | undefined {
	const range = optionRange(field);
	if (field.description === undefined) return range;
	return range === undefined
		? field.description
		: `${field.description} (${range})`;
}

// The errors of the options as one message, for the JSON text or for the
// options of fields that are not shown.
export function combinedOptionErrors(
	errors: ToolOptionErrors,
	shownKeys: readonly string[] = [],
): string | undefined {
	const messages = [
		...(errors.options === undefined ? [] : [errors.options]),
		...Object.entries(errors.fields)
			.filter(([key]) => !shownKeys.includes(key))
			.map(([key, message]) => `${key}: ${message}`),
	];
	return messages.length === 0 ? undefined : messages.join("; ");
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

// The errors of options the server rejected (`invalid_settings`), from the
// issues of the error's details, whose paths are relative to the options.
// Undefined when the details hold no issues.
export function optionIssueErrors(
	details: unknown,
): ToolOptionErrors | undefined {
	if (!isRecord(details) || !Array.isArray(details.issues)) return undefined;
	const whole: string[] = [];
	const fields: Record<string, string[]> = {};
	for (const issue of details.issues) {
		if (!isRecord(issue) || typeof issue.message !== "string") continue;
		const path = Array.isArray(issue.path) ? issue.path : [];
		const [key, ...rest] = path;
		if (typeof key !== "string") {
			whole.push(issue.message);
			continue;
		}
		const message =
			rest.length === 0 ? issue.message : `${rest.join(".")}: ${issue.message}`;
		fields[key] = [...(fields[key] ?? []), message];
	}
	if (whole.length === 0 && Object.keys(fields).length === 0) return undefined;
	const errors: ToolOptionErrors = {
		fields: Object.fromEntries(
			Object.entries(fields).map(([key, messages]) => [
				key,
				messages.join("; "),
			]),
		),
	};
	if (whole.length > 0) errors.options = whole.join("; ");
	return errors;
}
