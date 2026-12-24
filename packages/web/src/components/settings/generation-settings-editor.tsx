import {
	type GenerationSettings,
	type Preset,
	presetToSettings,
} from "@caw/shared";
import { useQuery } from "@tanstack/react-query";
import { useId, useMemo, useState } from "react";
import { type ApiError, errorMessage } from "../../lib/api.ts";
import type { ModelOption } from "../../lib/model-filter.ts";
import { providerLabel } from "../../lib/provider-names.ts";
import { providerModelsQuery, providersQuery } from "../../lib/queries.ts";
import {
	type FieldErrors,
	formFromSettings,
	NUMBER_PARAMS,
	PREFETCH_OPTIONS,
	REASONING_OPTIONS,
	type SettingsForm,
	type SettingsResult,
	setPrefetch,
	settingsFromForm,
} from "../../lib/settings-form.ts";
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
import { ModelCombobox } from "./model-combobox.tsx";
import { ToolsField } from "./tools-field.tsx";

// Form state for editing `original`; `result` is the edited settings or the
// field errors. Choosing a preset makes the form start over from it.
export function useSettingsDraft(original: GenerationSettings): {
	form: SettingsForm;
	setForm: (form: SettingsForm) => void;
	result: SettingsResult;
} {
	const [form, setForm] = useState(() => formFromSettings(original));
	const result = useMemo(() => settingsFromForm(form), [form]);
	return { form, setForm, result };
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
	const id = useId();
	const known = presets.some((preset) => preset.id === form.presetId);
	return (
		<Field
			id={id}
			label="Preset"
			error={undefined}
			hint={
				form.presetId !== undefined && !known
					? "The preset these settings came from was deleted"
					: "Choosing a preset replaces all settings with its values"
			}
		>
			<Select
				value={known ? form.presetId : ""}
				onValueChange={(presetId) => {
					const preset = presets.find((p) => p.id === presetId);
					if (preset !== undefined) {
						onChange(formFromSettings(presetToSettings(preset)));
					}
				}}
			>
				<SelectTrigger id={id} className="w-full">
					<SelectValue
						placeholder={
							form.presetId === undefined ? "No preset" : "Deleted preset"
						}
					/>
				</SelectTrigger>
				<SelectContent>
					{presets.map((preset) => (
						<SelectItem key={preset.id} value={preset.id}>
							{preset.name}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
		</Field>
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
	const providerId = useId();
	const modelId = useId();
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
	if (models.isFetching) modelHint = "Loading models...";
	else if (models.isError) {
		modelHint = `Could not list the models: ${errorMessage(models.error)}`;
	}

	return (
		<div className="grid gap-3 sm:grid-cols-2">
			<Field
				id={providerId}
				label="Provider"
				error={errors.provider}
				hint={
					providers.data !== undefined &&
					form.provider !== "" &&
					!providers.data.some((p) => p.id === form.provider)
						? "This provider is not configured"
						: undefined
				}
			>
				<Select
					value={form.provider}
					onValueChange={(provider) =>
						onChange({ ...form, provider, model: "" })
					}
				>
					<SelectTrigger
						id={providerId}
						className="w-full"
						{...invalidProps(providerId, errors.provider)}
					>
						<SelectValue placeholder="Choose a provider" />
					</SelectTrigger>
					<SelectContent>
						{ids.map((id) => (
							<SelectItem key={id} value={id}>
								{providerLabel(id, providers.data)}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			</Field>
			<Field id={modelId} label="Model" error={errors.model} hint={modelHint}>
				<ModelCombobox
					id={modelId}
					value={form.model}
					models={options}
					onChange={(model) => onChange({ ...form, model })}
					{...invalidProps(modelId, errors.model)}
				/>
			</Field>
		</div>
	);
}

// Radix Select items cannot have an empty value.
const REASONING_UNSET = "unset";

function ReasoningField({
	form,
	error,
	onChange,
}: {
	form: SettingsForm;
	error: string | undefined;
	onChange: (form: SettingsForm) => void;
}) {
	const id = useId();
	return (
		<Field id={id} label="Reasoning" error={error}>
			<Select
				value={form.reasoning === "" ? REASONING_UNSET : form.reasoning}
				onValueChange={(value) =>
					onChange({
						...form,
						reasoning:
							REASONING_OPTIONS.find((option) => option.value === value)
								?.value ?? "",
					})
				}
			>
				<SelectTrigger id={id} className="w-full" {...invalidProps(id, error)}>
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					<SelectItem value={REASONING_UNSET}>Default</SelectItem>
					{REASONING_OPTIONS.map(({ value, label }) => (
						<SelectItem key={value} value={value}>
							{label}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
		</Field>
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
	const modeId = useId();
	const maxId = useId();
	return (
		<fieldset className="flex flex-col gap-3">
			<legend className="mb-1 text-xs font-medium">URL prefetch</legend>
			<p className="text-xs text-muted-foreground">
				Fetch the URLs in the message with web_fetch before the model is called.
				Turning it on enables web_fetch.
			</p>
			<div className="grid gap-3 sm:grid-cols-2">
				<Field id={modeId} label="Prefetch" error={errors.prefetchUrls}>
					<Select
						value={form.prefetch}
						onValueChange={(value) => {
							const option = PREFETCH_OPTIONS.find((o) => o.value === value);
							if (option !== undefined) {
								onChange(setPrefetch(form, option.value));
							}
						}}
					>
						<SelectTrigger id={modeId} className="w-full">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{PREFETCH_OPTIONS.map(({ value, label }) => (
								<SelectItem key={value} value={value}>
									{label}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				</Field>
				{form.prefetch !== "off" && (
					<Field
						id={maxId}
						label="Max URLs"
						error={errors.prefetchMaxUrls}
						hint="Leave empty for the default (3)"
					>
						<Input
							id={maxId}
							inputMode="numeric"
							placeholder="3"
							autoComplete="off"
							value={form.prefetchMaxUrls}
							onChange={(event) =>
								onChange({ ...form, prefetchMaxUrls: event.target.value })
							}
							{...invalidProps(maxId, errors.prefetchMaxUrls)}
						/>
					</Field>
				)}
			</div>
		</fieldset>
	);
}

function JsonField({
	label,
	hint,
	placeholder,
	value,
	error,
	onChange,
}: {
	label: string;
	hint: string;
	placeholder: string;
	value: string;
	error: string | undefined;
	onChange: (value: string) => void;
}) {
	const id = useId();
	return (
		<Field id={id} label={label} error={error} hint={hint}>
			<Textarea
				id={id}
				className="min-h-20 font-mono text-xs md:text-xs"
				spellCheck={false}
				placeholder={placeholder}
				value={value}
				onChange={(event) => onChange(event.target.value)}
				{...invalidProps(id, error)}
			/>
		</Field>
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
	const systemId = useId();
	const paramId = useId();
	const stopId = useId();

	return (
		<div className="flex flex-col gap-4">
			{presets !== undefined && (
				<PresetField form={form} presets={presets} onChange={onChange} />
			)}
			<ModelFields form={form} errors={errors} onChange={onChange} />
			<Field id={systemId} label="System prompt" error={errors.system}>
				<Textarea
					id={systemId}
					className="max-h-64 min-h-24"
					value={form.system}
					onChange={(event) =>
						onChange({ ...form, system: event.target.value })
					}
				/>
			</Field>
			<fieldset className="flex flex-col gap-3">
				<legend className="mb-1 text-xs font-medium">Parameters</legend>
				<p className="text-xs text-muted-foreground">
					Leave a parameter empty to use the provider's default.
				</p>
				<div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
					{NUMBER_PARAMS.map(({ key, label }) => {
						const id = `${paramId}-${key}`;
						return (
							<Field key={key} id={id} label={label} error={errors[key]}>
								<Input
									id={id}
									inputMode="decimal"
									placeholder="Default"
									autoComplete="off"
									value={form.params[key]}
									onChange={(event) =>
										onChange({
											...form,
											params: { ...form.params, [key]: event.target.value },
										})
									}
									{...invalidProps(id, errors[key])}
								/>
							</Field>
						);
					})}
					<ReasoningField
						form={form}
						error={errors.reasoning}
						onChange={onChange}
					/>
				</div>
				<Field
					id={stopId}
					label="Stop sequences"
					error={errors.stopSequences}
					hint="A JSON array of strings"
				>
					<Input
						id={stopId}
						className="font-mono"
						placeholder="Default"
						autoComplete="off"
						spellCheck={false}
						value={form.stopSequences}
						onChange={(event) =>
							onChange({ ...form, stopSequences: event.target.value })
						}
						{...invalidProps(stopId, errors.stopSequences)}
					/>
				</Field>
			</fieldset>
			<PrefetchField form={form} errors={errors} onChange={onChange} />
			<ToolsField form={form} errors={errors} onChange={onChange} />
			<JsonField
				label="Provider options"
				hint="Provider-specific options as JSON, keyed by provider"
				placeholder={'{ "openai": { "reasoningEffort": "low" } }'}
				value={form.providerOptions}
				error={errors.providerOptions}
				onChange={(providerOptions) => onChange({ ...form, providerOptions })}
			/>
			<JsonField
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
