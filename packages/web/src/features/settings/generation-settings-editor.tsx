import {
	type GenerationSettings,
	type Preset,
	presetToSettings,
} from "@caw/shared";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useMemo, useState } from "react";
import { type ApiError, errorMessage } from "../../api/client.ts";
import { providerModelsQuery, providersQuery } from "../../api/queries.ts";
import type { Provider } from "../../api/types.ts";
import { CodeField, Field, TextField } from "../../components/common/field.tsx";
import { SelectField } from "../../components/common/select-field.tsx";
import { MarkdownTextarea } from "../../components/markdown/markdown-textarea.tsx";
import { providerLabel } from "../../lib/provider-names.ts";
import { ModelCombobox } from "./model-combobox.tsx";
import type { ModelOption } from "./model-filter.ts";
import { ParamsField } from "./params-field.tsx";
import { optionsSpec } from "./provider-options.ts";
import { ProviderOptionsField } from "./provider-options-field.tsx";
import {
	type SettingsResult,
	sameFields,
	settingsFromForm,
} from "./read-settings-form.ts";
import type { FieldErrors } from "./settings-fields.ts";
import {
	formFromSettings,
	PREFETCH_OPTIONS,
	type SettingsForm,
	setPrefetch,
} from "./settings-form.ts";
import {
	compactThresholdState,
	isCompactThresholdLow,
	PROVIDER_SPECIFIC,
} from "./settings-form-view.ts";
import { ToolsField } from "./tools-field.tsx";

// Form state for editing `original`; `result` is the edited settings or the
// field errors, and `changed` tells whether it differs from `original` as it was
// at first. Choosing a preset makes the form start over from it.
export function useSettingsDraft(original: GenerationSettings): {
	form: SettingsForm;
	setForm: (form: SettingsForm) => void;
	result: SettingsResult;
	changed: boolean;
} {
	const [opened] = useState(() => formFromSettings(original));
	const [form, setForm] = useState(opened);
	const result = useMemo(() => settingsFromForm(form), [form]);
	const changed = useMemo(() => !sameFields(form, opened), [form, opened]);
	return { form, setForm, result, changed };
}

// The provider reports manually configured models even when its list fails.
function modelsFromError(error: ApiError | null): ModelOption[] {
	const details: unknown = error?.details;
	if (typeof details !== "object" || details === null) return [];
	if (!("models" in details) || !Array.isArray(details.models)) return [];
	return details.models.flatMap((model: unknown) =>
		typeof model === "object" &&
		model !== null &&
		"id" in model &&
		typeof model.id === "string"
			? [{ id: model.id }]
			: [],
	);
}

function PresetField({
	form,
	presets,
	onChange,
}: {
	form: SettingsForm;
	presets: readonly Preset[];
	onChange: (form: SettingsForm) => void;
}) {
	const known = presets.some((preset) => preset.id === form.presetId);
	return (
		<SelectField
			label="Preset"
			hint={
				form.presetId !== undefined && !known
					? "The preset these settings came from was deleted"
					: "Choosing a preset replaces all settings with its values"
			}
			placeholder={form.presetId === undefined ? "No preset" : "Deleted preset"}
			options={presets.map(({ id, name }) => ({ value: id, label: name }))}
			value={form.presetId ?? null}
			onChange={(presetId) => {
				const preset = presets.find((p) => p.id === presetId);
				if (preset !== undefined) {
					onChange(formFromSettings(presetToSettings(preset)));
				}
			}}
		/>
	);
}

function ModelFields({
	form,
	errors,
	onChange,
}: {
	form: SettingsForm;
	errors: FieldErrors;
	onChange: (form: SettingsForm) => void;
}) {
	const providers = useQuery(providersQuery);
	const models = useQuery({
		...providerModelsQuery(form.provider),
		enabled: form.provider !== "",
	});
	const ids = providers.data?.map((provider) => provider.id) ?? [];
	if (form.provider !== "" && !ids.includes(form.provider)) {
		ids.push(form.provider);
	}
	const options: ModelOption[] =
		models.data?.models ?? modelsFromError(models.error);

	let modelHint = "Pick from the list or type a model name";
	if (models.isFetching) modelHint = "Loading models…";
	else if (models.isError) {
		modelHint = `Could not list the models: ${errorMessage(models.error)}`;
	}

	return (
		<div className="grid gap-3 sm:grid-cols-2">
			<SelectField
				label="Provider"
				error={errors.provider}
				hint={
					providers.data !== undefined &&
					form.provider !== "" &&
					!providers.data.some((p) => p.id === form.provider)
						? "This provider is not configured"
						: undefined
				}
				placeholder="Choose a provider"
				options={ids.map((id) => ({
					value: id,
					label: providerLabel(id, providers.data),
				}))}
				value={form.provider}
				onChange={(provider) => onChange({ ...form, provider, model: "" })}
			/>
			<Field label="Model" error={errors.model} hint={modelHint}>
				{(control) => (
					<ModelCombobox
						{...control}
						value={form.model}
						models={options}
						onChange={(model) => onChange({ ...form, model })}
					/>
				)}
			</Field>
		</div>
	);
}

function PrefetchField({
	form,
	errors,
	onChange,
}: {
	form: SettingsForm;
	errors: FieldErrors;
	onChange: (form: SettingsForm) => void;
}) {
	return (
		<fieldset className="flex flex-col gap-3">
			<legend className="mb-1 text-xs font-medium">URL prefetch</legend>
			<p className="text-xs text-muted-foreground">
				Fetch the URLs in the message with web_fetch before the model is called.
				Turning it on enables web_fetch.
			</p>
			<div className="grid gap-3 sm:grid-cols-2">
				<SelectField
					label="Prefetch"
					error={errors.prefetchUrls}
					options={PREFETCH_OPTIONS}
					value={form.prefetch}
					onChange={(prefetch) => onChange(setPrefetch(form, prefetch))}
				/>
				{form.prefetch !== "off" && (
					<TextField
						label="Max URLs"
						error={errors.prefetchMaxUrls}
						hint="Leave empty for the default (3)"
						inputMode="numeric"
						placeholder="3"
						value={form.prefetchMaxUrls}
						onChange={(prefetchMaxUrls) =>
							onChange({ ...form, prefetchMaxUrls })
						}
					/>
				)}
			</div>
		</fieldset>
	);
}

function ElideThresholdField({
	form,
	errors,
	onChange,
}: {
	form: SettingsForm;
	errors: FieldErrors;
	onChange: (form: SettingsForm) => void;
}) {
	return (
		<TextField
			label="Leave out old tool results above (tokens)"
			error={errors.elideToolResultsThreshold}
			hint="When the input is longer than this, tool results are sent as a short text instead, from the oldest, until the input is about half as long. They stay in the conversation, and the model can call the tools again. The tokens are estimated, so stay well below the model's limit. Leave empty to send them all."
			className="sm:w-32"
			inputMode="numeric"
			placeholder="Never"
			value={form.elideToolResultsThreshold}
			onChange={(elideToolResultsThreshold) =>
				onChange({ ...form, elideToolResultsThreshold })
			}
		/>
	);
}

function CompactThresholdField({
	form,
	errors,
	provider,
	onChange,
}: {
	form: SettingsForm;
	errors: FieldErrors;
	provider: Provider | undefined;
	onChange: (form: SettingsForm) => void;
}) {
	const state = compactThresholdState(form, provider);
	if (state === "hidden") return null;
	let hint: ReactNode = "Not used by this provider";
	if (state === "sent") {
		hint = (
			<>
				When the input is longer than this, the provider replaces the older
				history with a summary, which loses its details. A value too low
				compacts it for every reply and makes them slow. Leave empty to never
				compact.
				{isCompactThresholdLow(form.compactThreshold) && (
					<span className="text-warning">
						{" "}
						Below 20,000, a web search or a tool result may not fit, and the
						model can repeat it without ever finishing the reply.
					</span>
				)}
			</>
		);
	}
	return (
		<TextField
			label="Compact history above (tokens)"
			badge={PROVIDER_SPECIFIC}
			error={errors.compactThreshold}
			hint={hint}
			className="sm:w-32"
			inputMode="numeric"
			placeholder="Never"
			value={form.compactThreshold}
			onChange={(compactThreshold) => onChange({ ...form, compactThreshold })}
		/>
	);
}

// Edits a whole set of generation settings. Shared by the composer's
// settings, "Regenerate with changes" and the preset editor; the preset
// field is shown when `presets` is given.
export function GenerationSettingsEditor({
	form,
	errors,
	onChange,
	presets,
}: {
	form: SettingsForm;
	errors: FieldErrors;
	onChange: (form: SettingsForm) => void;
	presets?: readonly Preset[];
}) {
	const providers = useQuery(providersQuery);
	const provider = providers.data?.find((p) => p.id === form.provider);
	const options = provider?.options;
	const spec = useMemo(() => optionsSpec(options), [options]);
	return (
		<div className="flex flex-col gap-4">
			{presets !== undefined && (
				<PresetField form={form} presets={presets} onChange={onChange} />
			)}
			<ModelFields form={form} errors={errors} onChange={onChange} />
			<Field label="System prompt" error={errors.system}>
				{(control) => (
					<MarkdownTextarea
						{...control}
						className="max-h-64 min-h-24"
						value={form.system}
						onChange={(event) =>
							onChange({ ...form, system: event.target.value })
						}
					/>
				)}
			</Field>
			<ParamsField
				form={form}
				errors={errors}
				supported={provider?.supportedParams}
				onChange={onChange}
			/>
			<PrefetchField form={form} errors={errors} onChange={onChange} />
			<ToolsField
				form={form}
				errors={errors}
				providerType={provider?.type}
				onChange={onChange}
			/>
			<ElideThresholdField form={form} errors={errors} onChange={onChange} />
			<CompactThresholdField
				form={form}
				errors={errors}
				provider={provider}
				onChange={onChange}
			/>
			<ProviderOptionsField
				form={form}
				errors={errors}
				spec={spec}
				onChange={onChange}
			/>
			<CodeField
				className="min-h-20"
				label="Extra body"
				hint="JSON merged into the request body before it is sent"
				placeholder={'{ "key": "value" }'}
				value={form.extraBody}
				error={errors.extraBody}
				onChange={(extraBody) => onChange({ ...form, extraBody })}
			/>
		</div>
	);
}
