import { hasConnectionFields } from "@caw/shared";
import { useState } from "react";
import { apiCall, client } from "../../api/client.ts";
import type { Provider } from "../../api/types.ts";
import { CodeField, TextField } from "../../components/common/field.tsx";
import { FormDialog } from "../../components/common/form-dialog.tsx";
import { SelectField } from "../../components/common/select-field.tsx";
import { providerLabel } from "../../lib/provider-names.ts";
import {
	API_KEY_MODES,
	formFromProvider,
	hasStoredSecret,
	isProviderFormChanged,
	newProviderForm,
	PROVIDER_TYPES,
	type ProviderErrors,
	type ProviderForm,
	type ProviderRequests,
	providerRequests,
	withIdCandidate,
} from "./provider-form.ts";

// The key goes to the secrets endpoint first so that the provider never
// refers to a key that failed to save.
async function saveProvider(requests: ProviderRequests): Promise<Provider> {
	const { secret } = requests;
	if (secret !== undefined) {
		await apiCall(
			client.api.secrets[":name"].$put({
				param: { name: secret.name },
				json: { value: secret.value },
			}),
		);
	}
	return apiCall(
		client.api.providers[":id"].$put({
			param: { id: requests.id },
			json: requests.body,
		}),
	);
}

function ApiKeyFields({
	form,
	errors,
	stored,
	onChange,
}: {
	form: ProviderForm;
	errors: ProviderErrors;
	stored: boolean;
	onChange: (form: ProviderForm) => void;
}) {
	switch (form.apiKeyMode) {
		case "none":
			return null;
		case "secret":
			return (
				<div className="grid gap-3 sm:grid-cols-2">
					<TextField
						label="API key"
						error={errors.secretValue}
						hint={
							stored
								? "Set. Leave empty to keep the stored key."
								: "Stored in secrets.json; it is not shown again."
						}
						type="password"
						spellCheck={false}
						placeholder={stored ? "Set" : "Not set"}
						value={form.secretValue}
						onChange={(secretValue) => onChange({ ...form, secretValue })}
					/>
					<TextField
						label="Secret name"
						error={errors.secretName}
						hint="The name the key is stored under"
						spellCheck={false}
						placeholder={form.id.trim() || "Provider ID"}
						value={form.secretName}
						onChange={(secretName) => onChange({ ...form, secretName })}
					/>
				</div>
			);
		case "env":
			return (
				<TextField
					label="Variable name"
					error={errors.envName}
					hint="Read from the server's environment"
					className="font-mono"
					spellCheck={false}
					placeholder="OPENAI_API_KEY"
					value={form.envName}
					onChange={(envName) => onChange({ ...form, envName })}
				/>
			);
		case "command":
			return (
				<TextField
					label="Command"
					error={errors.command}
					hint="A JSON array of the program and its arguments; the key is read from its output"
					className="font-mono"
					spellCheck={false}
					placeholder='["op", "read", "op://vault/item/key"]'
					value={form.command}
					onChange={(command) => onChange({ ...form, command })}
				/>
			);
	}
}

// An open dialog adding a provider or editing `existing`; render it only
// while it should be shown.
export function ProviderDialog({
	existing,
	providers,
	onSaved,
	onOpenChange,
}: {
	existing: Provider | undefined;
	// The configured providers, for the IDs in use and the title.
	providers: readonly Provider[];
	onSaved: (provider: Provider) => void;
	onOpenChange: (open: boolean) => void;
}) {
	const takenIds = providers
		.map((provider) => provider.id)
		.filter((id) => id !== existing?.id);
	// Kept in component state only (not in a query or mutation cache), since
	// it may hold a key typed in.
	const [opened] = useState<ProviderForm>(() =>
		existing === undefined
			? newProviderForm(takenIds)
			: formFromProvider(existing),
	);
	const [form, setForm] = useState(opened);
	const [submitted, setSubmitted] = useState(false);

	const result = providerRequests(form, existing, takenIds);
	// A new provider's ID follows the name and the type until it is typed in.
	const update = (next: ProviderForm) =>
		setForm(existing === undefined ? withIdCandidate(next, takenIds) : next);
	const errors: ProviderErrors = submitted && !result.ok ? result.errors : {};
	const stored = hasStoredSecret(form, existing);
	const connectionFields = hasConnectionFields(form.type);
	const label =
		existing === undefined
			? form.name.trim() || form.id.trim()
			: providerLabel(existing.id, providers);

	const submit = async () => {
		setSubmitted(true);
		if (!result.ok) return false;
		onSaved(await saveProvider(result.requests));
	};

	return (
		<FormDialog
			size="large"
			title={existing === undefined ? "Add provider" : `Edit ${label}`}
			description="After saving, the model list is requested to check the connection."
			submitLabel="Save"
			failureTitle={`Could not ${existing === undefined ? "add" : "save"} the provider "${label}"`}
			invalid={Object.keys(errors).length > 0}
			unsaved={isProviderFormChanged(form, opened)}
			// Fixed, so that nothing typed in gets into the question.
			target={existing === undefined ? "the new provider" : "this provider"}
			onSubmit={submit}
			onOpenChange={onOpenChange}
		>
			<div className="grid gap-3 sm:grid-cols-2">
				<TextField
					label="Name"
					error={errors.name}
					hint="Shown in lists; can be changed at any time"
					spellCheck={false}
					placeholder={form.id.trim() || undefined}
					value={form.name}
					onChange={(name) => update({ ...form, name })}
				/>
				<TextField
					label="ID"
					error={errors.id}
					hint={
						existing === undefined
							? "Presets and generations refer to the provider by this ID"
							: "The ID cannot be changed"
					}
					className="font-mono"
					spellCheck={false}
					disabled={existing !== undefined}
					value={form.id}
					onChange={(id) => setForm({ ...form, id, idEdited: true })}
				/>
				<SelectField
					label="Type"
					options={PROVIDER_TYPES}
					value={form.type}
					onChange={(type) => update({ ...form, type })}
				/>
			</div>
			{connectionFields ? (
				<>
					<TextField
						label="Base URL"
						error={errors.baseURL}
						hint={
							form.type === "openai-compatible"
								? "The API endpoint, e.g. http://localhost:11434/v1"
								: "Leave empty for the provider's default endpoint"
						}
						spellCheck={false}
						value={form.baseURL}
						onChange={(baseURL) => setForm({ ...form, baseURL })}
					/>
					<SelectField
						label="API key source"
						options={API_KEY_MODES}
						value={form.apiKeyMode}
						onChange={(apiKeyMode) => setForm({ ...form, apiKeyMode })}
					/>
					<ApiKeyFields
						form={form}
						errors={errors}
						stored={stored}
						onChange={setForm}
					/>
				</>
			) : (
				<p className="text-sm text-muted-foreground">
					Uses your ChatGPT plan instead of an API key. After saving, sign in
					with ChatGPT from the provider list.
				</p>
			)}
			<CodeField
				label="Models"
				error={errors.models}
				hint="Models offered in addition to the provider's list, one per line"
				value={form.models}
				onChange={(models) => setForm({ ...form, models })}
			/>
			{connectionFields && (
				<CodeField
					label="Headers"
					error={errors.headers}
					hint="Extra request headers, one Name: value per line"
					value={form.headers}
					onChange={(headers) => setForm({ ...form, headers })}
				/>
			)}
		</FormDialog>
	);
}
