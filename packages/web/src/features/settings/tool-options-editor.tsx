import type { JsonObject, JsonValue } from "@caw/shared";
import { CodeField, TextField } from "../../components/common/field.tsx";
import { SelectField } from "../../components/common/select-field.tsx";
import {
	combinedOptionErrors,
	editOptionField,
	editOptionsJson,
	type OptionField,
	optionDefault,
	optionHint,
	optionText,
	type ToolOptionErrors,
	type ToolOptionsDraft,
	toolOptionsView,
} from "./tool-options.ts";

function OptionInput({
	field,
	value,
	defaultValue,
	error,
	onChange,
}: {
	field: OptionField;
	value: string;
	defaultValue: JsonValue | undefined;
	error: string | undefined;
	onChange: (text: string) => void;
}) {
	const placeholder =
		defaultValue === undefined ? undefined : optionText(defaultValue);
	const shared = { label: field.key, error, hint: optionHint(field) };
	if (field.type === "boolean" || field.choices !== undefined) {
		const choices = field.choices ?? ["true", "false"];
		const emptyLabel =
			placeholder === undefined ? "Not set" : `Default (${placeholder})`;
		return (
			<SelectField
				{...shared}
				emptyLabel={emptyLabel}
				options={choices.map((value) => ({ value, label: value }))}
				value={value === "" ? null : value}
				onChange={(choice) => onChange(choice ?? "")}
			/>
		);
	}
	return (
		<TextField
			{...shared}
			inputMode={
				field.type === "integer"
					? "numeric"
					: field.type === "number"
						? "decimal"
						: undefined
			}
			placeholder={placeholder ?? "Not set"}
			spellCheck={false}
			value={value}
			onChange={onChange}
		/>
	);
}

// A field per option. Those left empty are not set and show the default
// (`defaults` before the schema's) as their placeholder.
export function OptionInputs({
	fields,
	values,
	defaults,
	errors,
	onChange,
}: {
	fields: readonly OptionField[];
	// The texts and the errors, by option key.
	values: Readonly<Record<string, string>>;
	defaults?: JsonObject;
	errors: Readonly<Record<string, string>>;
	onChange: (key: string, text: string) => void;
}) {
	return (
		<div className="grid gap-3 sm:grid-cols-2">
			{fields.map((field) => (
				<OptionInput
					key={field.key}
					field={field}
					value={values[field.key] ?? ""}
					defaultValue={optionDefault(field, defaults)}
					error={errors[field.key]}
					onChange={(text) => onChange(field.key, text)}
				/>
			))}
		</div>
	);
}

// Edits one tool's options: a field per option when the schema allows it,
// JSON text otherwise.
export function ToolOptionsEditor({
	name,
	schema,
	draft,
	defaults,
	errors,
	onChange,
}: {
	name: string;
	// The JSON Schema of the options; undefined when unknown.
	schema: JsonValue | undefined;
	draft: ToolOptionsDraft;
	defaults?: JsonObject;
	errors: ToolOptionErrors;
	onChange: (draft: ToolOptionsDraft) => void;
}) {
	const view = toolOptionsView(draft, schema);

	if (view.kind === "json") {
		return (
			<CodeField
				label={`${name} options`}
				error={combinedOptionErrors(errors)}
				hint="Options as a JSON object; empty means {}"
				placeholder="{}"
				value={view.text}
				onChange={(text) => onChange(editOptionsJson(text))}
			/>
		);
	}

	const otherErrors = combinedOptionErrors(
		errors,
		view.fields.map((field) => field.key),
	);
	return (
		<fieldset className="flex min-w-0 flex-col gap-3">
			<legend className="sr-only">{`${name} options`}</legend>
			{view.fields.length === 0 && (
				<p className="text-xs text-muted-foreground">
					This tool has no options.
				</p>
			)}
			{otherErrors !== undefined && (
				<p className="text-xs text-destructive">{otherErrors}</p>
			)}
			{view.fields.length > 0 && (
				<OptionInputs
					fields={view.fields}
					values={view.values}
					defaults={defaults}
					errors={errors.fields}
					onChange={(key, text) => onChange(editOptionField(view, key, text))}
				/>
			)}
		</fieldset>
	);
}
