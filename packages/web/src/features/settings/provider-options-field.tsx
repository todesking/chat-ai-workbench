import { CodeField } from "../../components/common/field.tsx";
import {
	editProviderOption,
	editProviderOptionsJson,
	type OptionsSpec,
	providerOptionsView,
} from "./provider-options.ts";
import { type FieldErrors, providerOptionErrors } from "./settings-fields.ts";
import type { SettingsForm } from "./settings-form.ts";
import { OptionInputs } from "./tool-options-editor.tsx";

// The provider's own options: a field per option it declares, and JSON for the
// rest.
export function ProviderOptionsField({
	form,
	errors,
	spec,
	onChange,
}: {
	form: SettingsForm;
	errors: FieldErrors;
	// Undefined when the provider does not declare its options.
	spec: OptionsSpec | undefined;
	onChange: (form: SettingsForm) => void;
}) {
	const view = providerOptionsView(form.providerOptions, spec);
	const optionErrors = providerOptionErrors(errors);
	return (
		<>
			{view.fields.length > 0 && (
				<fieldset className="flex min-w-0 flex-col gap-3">
					<legend className="mb-1 text-xs font-medium">
						Options of the provider
					</legend>
					{view.stale ? (
						<p className="text-xs text-warning">
							These are the options of the provider chosen before. They are kept
							until the errors are fixed.
						</p>
					) : (
						<p className="text-xs text-muted-foreground">
							Leave an option unset to use the provider's default.
						</p>
					)}
					<OptionInputs
						fields={view.fields}
						values={view.values}
						errors={optionErrors.fields}
						onChange={(key, text) =>
							onChange({
								...form,
								providerOptions: editProviderOption(view, key, text),
							})
						}
					/>
				</fieldset>
			)}
			<CodeField
				className="min-h-20"
				label="Provider options"
				hint={
					view.fields.length > 0
						? "Other provider-specific options as JSON, keyed by provider"
						: "Provider-specific options as JSON, keyed by provider"
				}
				placeholder={'{ "openai": { "reasoningEffort": "low" } }'}
				value={view.json}
				error={optionErrors.options}
				onChange={(json) =>
					onChange({
						...form,
						providerOptions: editProviderOptionsJson(view, json),
					})
				}
			/>
		</>
	);
}
