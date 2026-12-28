import { useQuery } from "@tanstack/react-query";
import { providerModelsQuery } from "../../api/queries.ts";
import { TextField } from "../../components/common/field.tsx";
import { SelectField } from "../../components/common/select-field.tsx";
import { type FieldErrors, NUMBER_PARAMS } from "./settings-fields.ts";
import type { SettingsForm } from "./settings-form.ts";
import {
	type ParamKey,
	paramState,
	reasoningChoices,
} from "./settings-form-view.ts";

const NOT_SENT = "Not sent to this provider";

function ReasoningField({
	form,
	error,
	hint,
	onChange,
}: {
	form: SettingsForm;
	error: string | undefined;
	hint: string | undefined;
	onChange: (form: SettingsForm) => void;
}) {
	const models = useQuery({
		...providerModelsQuery(form.provider),
		enabled: form.provider !== "",
	});
	const model = models.data?.models.find(({ id }) => id === form.model);
	const { options, unlisted } = reasoningChoices(
		form.reasoning,
		model?.reasoningLevels,
	);
	return (
		<SelectField
			label="Reasoning"
			error={error}
			hint={
				hint ??
				(unlisted ? (
					<span className="text-warning">
						Not in the model's list of levels
					</span>
				) : undefined)
			}
			emptyLabel="Default"
			options={options}
			value={form.reasoning === "" ? null : form.reasoning}
			onChange={(reasoning) =>
				onChange({ ...form, reasoning: reasoning ?? "" })
			}
		/>
	);
}

// The common parameters. Those the provider does not take are only shown
// while they are set, so that they can be cleared.
export function ParamsField({
	form,
	errors,
	supported,
	onChange,
}: {
	form: SettingsForm;
	errors: FieldErrors;
	// The parameters sent to the provider; undefined when it does not tell.
	supported: readonly ParamKey[] | undefined;
	onChange: (form: SettingsForm) => void;
}) {
	const state = (key: ParamKey) => paramState(form, key, supported);
	const hint = (key: ParamKey) =>
		state(key) === "unsent" ? NOT_SENT : undefined;

	return (
		<fieldset className="flex flex-col gap-3">
			<legend className="mb-1 text-xs font-medium">Parameters</legend>
			<p className="text-xs text-muted-foreground">
				Leave a parameter empty to use the provider's default.
			</p>
			<div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
				{NUMBER_PARAMS.filter(({ key }) => state(key) !== "hidden").map(
					({ key, label }) => (
						<TextField
							key={key}
							label={label}
							error={errors[key]}
							hint={hint(key)}
							inputMode="decimal"
							placeholder="Default"
							value={form.params[key]}
							onChange={(value) =>
								onChange({
									...form,
									params: { ...form.params, [key]: value },
								})
							}
						/>
					),
				)}
				{state("reasoning") !== "hidden" && (
					<ReasoningField
						form={form}
						error={errors.reasoning}
						hint={hint("reasoning")}
						onChange={onChange}
					/>
				)}
			</div>
			{state("stopSequences") !== "hidden" && (
				<TextField
					label="Stop sequences"
					error={errors.stopSequences}
					hint={hint("stopSequences") ?? "A JSON array of strings"}
					className="font-mono"
					placeholder="Default"
					spellCheck={false}
					value={form.stopSequences}
					onChange={(stopSequences) => onChange({ ...form, stopSequences })}
				/>
			)}
		</fieldset>
	);
}
