import type { JsonObject, JsonValue } from "@caw/shared";
import { useId } from "react";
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
} from "../../lib/tool-options.ts";
import { Field, invalidProps } from "../common/field.tsx";
import { Input } from "../ui/input.tsx";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "../ui/select.tsx";
import { Textarea } from "../ui/textarea.tsx";

// Radix Select items cannot have an empty value; chosen values are prefixed
// so that none of them can be taken for "not set".
const UNSET = "unset";
const CHOSEN = "=";

function OptionSelect({
	id,
	field,
	value,
	placeholder,
	error,
	onChange,
}: {
	id: string;
	field: OptionField;
	value: string;
	placeholder: string | undefined;
	error: string | undefined;
	onChange: (text: string) => void;
}) {
	const choices = field.choices ?? ["true", "false"];
	return (
		<Select
			value={value === "" ? UNSET : `${CHOSEN}${value}`}
			onValueChange={(chosen) =>
				onChange(chosen.startsWith(CHOSEN) ? chosen.slice(CHOSEN.length) : "")
			}
		>
			<SelectTrigger id={id} className="w-full" {...invalidProps(id, error)}>
				<SelectValue />
			</SelectTrigger>
			<SelectContent>
				<SelectItem value={UNSET}>
					{placeholder === undefined ? "Not set" : `Default (${placeholder})`}
				</SelectItem>
				{choices.map((choice) => (
					<SelectItem key={choice} value={`${CHOSEN}${choice}`}>
						{choice}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}

function OptionInput({
	id,
	field,
	value,
	defaultValue,
	error,
	onChange,
}: {
	id: string;
	field: OptionField;
	value: string;
	defaultValue: JsonValue | undefined;
	error: string | undefined;
	onChange: (text: string) => void;
}) {
	const placeholder =
		defaultValue === undefined ? undefined : optionText(defaultValue);
	return (
		<Field id={id} label={field.key} error={error} hint={optionHint(field)}>
			{field.type === "boolean" || field.choices !== undefined ? (
				<OptionSelect
					id={id}
					field={field}
					value={value}
					placeholder={placeholder}
					error={error}
					onChange={onChange}
				/>
			) : (
				<Input
					id={id}
					inputMode={
						field.type === "integer"
							? "numeric"
							: field.type === "number"
								? "decimal"
								: undefined
					}
					placeholder={placeholder ?? "Not set"}
					autoComplete="off"
					spellCheck={false}
					value={value}
					onChange={(event) => onChange(event.target.value)}
					{...invalidProps(id, error)}
				/>
			)}
		</Field>
	);
}

// Edits one tool's options: a field per option when the schema allows it,
// JSON text otherwise. Fields left empty are not set and show the default
// (`defaults` before the schema's) as their placeholder.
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
	const id = useId();
	const view = toolOptionsView(draft, schema);

	if (view.kind === "json") {
		const error = combinedOptionErrors(errors);
		return (
			<Field
				id={id}
				label={`${name} options`}
				error={error}
				hint="Options as a JSON object; empty means {}"
			>
				<Textarea
					id={id}
					className="min-h-16 font-mono text-xs md:text-xs"
					spellCheck={false}
					placeholder="{}"
					value={view.text}
					onChange={(event) => onChange(editOptionsJson(event.target.value))}
					{...invalidProps(id, error)}
				/>
			</Field>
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
				<div className="grid gap-3 sm:grid-cols-2">
					{view.fields.map((field) => (
						<OptionInput
							key={field.key}
							id={`${id}-${field.key}`}
							field={field}
							value={view.values[field.key] ?? ""}
							defaultValue={optionDefault(field, defaults)}
							error={errors.fields[field.key]}
							onChange={(text) =>
								onChange(editOptionField(view, field.key, text))
							}
						/>
					))}
				</div>
			)}
		</fieldset>
	);
}
