import { hasConnectionFields } from "@caw/shared";
import { useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { apiCall, client, errorMessage } from "../../lib/api.ts";
import type { Provider, ProviderType } from "../../lib/api-types.ts";
import {
	API_KEY_MODES,
	type ApiKeyMode,
	formFromProvider,
	hasStoredSecret,
	newProviderForm,
	PROVIDER_TYPES,
	type ProviderErrors,
	type ProviderForm,
	type ProviderRequests,
	providerRequests,
	withIdCandidate,
} from "../../lib/provider-form.ts";
import { providerLabel } from "../../lib/provider-names.ts";
import { refreshConfigStatusOn } from "../../lib/query.ts";
import { Field, invalidProps } from "../common/field.tsx";
import { Button } from "../ui/button.tsx";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "../ui/dialog.tsx";
import { Input } from "../ui/input.tsx";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "../ui/select.tsx";
import { Textarea } from "../ui/textarea.tsx";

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

function isProviderType(value: string): value is ProviderType {
	return PROVIDER_TYPES.some((t) => t.value === value);
}

function isApiKeyMode(value: string): value is ApiKeyMode {
	return API_KEY_MODES.some((m) => m.value === value);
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
	const id = useId();
	const valueId = `${id}-value`;
	const secretNameId = `${id}-secret-name`;
	const envId = `${id}-env`;
	const commandId = `${id}-command`;

	switch (form.apiKeyMode) {
		case "none":
			return null;
		case "secret":
			return (
				<div className="grid gap-3 sm:grid-cols-2">
					<Field
						id={valueId}
						label="API key"
						error={errors.secretValue}
						hint={
							stored
								? "Set. Leave empty to keep the stored key."
								: "Stored in secrets.json; it is not shown again."
						}
					>
						<Input
							id={valueId}
							type="password"
							autoComplete="off"
							spellCheck={false}
							placeholder={stored ? "Set" : "Not set"}
							value={form.secretValue}
							onChange={(event) =>
								onChange({ ...form, secretValue: event.target.value })
							}
							{...invalidProps(valueId, errors.secretValue)}
						/>
					</Field>
					<Field
						id={secretNameId}
						label="Secret name"
						error={errors.secretName}
						hint="The name the key is stored under"
					>
						<Input
							id={secretNameId}
							autoComplete="off"
							spellCheck={false}
							placeholder={form.id.trim() || "Provider ID"}
							value={form.secretName}
							onChange={(event) =>
								onChange({ ...form, secretName: event.target.value })
							}
							{...invalidProps(secretNameId, errors.secretName)}
						/>
					</Field>
				</div>
			);
		case "env":
			return (
				<Field
					id={envId}
					label="Variable name"
					error={errors.envName}
					hint="Read from the server's environment"
				>
					<Input
						id={envId}
						className="font-mono"
						autoComplete="off"
						spellCheck={false}
						placeholder="OPENAI_API_KEY"
						value={form.envName}
						onChange={(event) =>
							onChange({ ...form, envName: event.target.value })
						}
						{...invalidProps(envId, errors.envName)}
					/>
				</Field>
			);
		case "command":
			return (
				<Field
					id={commandId}
					label="Command"
					error={errors.command}
					hint="A JSON array of the program and its arguments; the key is read from its output"
				>
					<Input
						id={commandId}
						className="font-mono"
						autoComplete="off"
						spellCheck={false}
						placeholder='["op", "read", "op://vault/item/key"]'
						value={form.command}
						onChange={(event) =>
							onChange({ ...form, command: event.target.value })
						}
						{...invalidProps(commandId, errors.command)}
					/>
				</Field>
			);
	}
}

function ProviderFormBody({
	existing,
	takenIds,
	onSaved,
	onOpenChange,
}: {
	existing: Provider | undefined;
	takenIds: readonly string[];
	onSaved: (provider: Provider) => void;
	onOpenChange: (open: boolean) => void;
}) {
	const id = useId();
	const nameId = `${id}-name`;
	const idId = `${id}-id`;
	const typeId = `${id}-type`;
	const baseUrlId = `${id}-base-url`;
	const keyModeId = `${id}-key-mode`;
	const modelsId = `${id}-models`;
	const headersId = `${id}-headers`;
	// Kept in component state only (not in a query or mutation cache), since
	// it may hold a key typed in.
	const [form, setForm] = useState<ProviderForm>(() =>
		existing === undefined
			? newProviderForm(takenIds)
			: formFromProvider(existing),
	);
	const [submitted, setSubmitted] = useState(false);
	const queryClient = useQueryClient();
	const [saving, setSaving] = useState(false);
	const [saveError, setSaveError] = useState<string | null>(null);

	const result = providerRequests(form, existing, takenIds);
	// A new provider's ID follows the name and the type until it is typed in.
	const update = (next: ProviderForm) =>
		setForm(existing === undefined ? withIdCandidate(next, takenIds) : next);
	const errors: ProviderErrors = submitted && !result.ok ? result.errors : {};
	const stored = hasStoredSecret(form, existing);
	const connectionFields = hasConnectionFields(form.type);

	const submit = async () => {
		setSubmitted(true);
		if (!result.ok) return;
		setSaving(true);
		setSaveError(null);
		try {
			const saved = await saveProvider(result.requests);
			onSaved(saved);
			onOpenChange(false);
		} catch (error) {
			refreshConfigStatusOn(queryClient, error);
			setSaveError(errorMessage(error));
		} finally {
			setSaving(false);
		}
	};

	return (
		<form
			className="flex min-h-0 flex-1 flex-col gap-4"
			onSubmit={(event) => {
				event.preventDefault();
				void submit();
			}}
		>
			<div className="-mx-4 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-1">
				<div className="grid gap-3 sm:grid-cols-2">
					<Field
						id={nameId}
						label="Name"
						error={errors.name}
						hint="Shown in lists; can be changed at any time"
					>
						<Input
							id={nameId}
							autoComplete="off"
							spellCheck={false}
							placeholder={form.id.trim() || undefined}
							value={form.name}
							onChange={(event) =>
								update({ ...form, name: event.target.value })
							}
							{...invalidProps(nameId, errors.name)}
						/>
					</Field>
					<Field
						id={idId}
						label="ID"
						error={errors.id}
						hint={
							existing === undefined
								? "Presets and generations refer to the provider by this ID"
								: "The ID cannot be changed"
						}
					>
						<Input
							id={idId}
							className="font-mono"
							autoComplete="off"
							spellCheck={false}
							disabled={existing !== undefined}
							value={form.id}
							onChange={(event) =>
								setForm({ ...form, id: event.target.value, idEdited: true })
							}
							{...invalidProps(idId, errors.id)}
						/>
					</Field>
					<Field id={typeId} label="Type" error={undefined}>
						<Select
							value={form.type}
							onValueChange={(type) => {
								if (isProviderType(type)) update({ ...form, type });
							}}
						>
							<SelectTrigger id={typeId} className="w-full">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								{PROVIDER_TYPES.map((type) => (
									<SelectItem key={type.value} value={type.value}>
										{type.label}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</Field>
				</div>
				{connectionFields ? (
					<>
						<Field
							id={baseUrlId}
							label="Base URL"
							error={errors.baseURL}
							hint={
								form.type === "openai-compatible"
									? "The API endpoint, e.g. http://localhost:11434/v1"
									: "Leave empty for the provider's default endpoint"
							}
						>
							<Input
								id={baseUrlId}
								autoComplete="off"
								spellCheck={false}
								value={form.baseURL}
								onChange={(event) =>
									setForm({ ...form, baseURL: event.target.value })
								}
								{...invalidProps(baseUrlId, errors.baseURL)}
							/>
						</Field>
						<Field id={keyModeId} label="API key source" error={undefined}>
							<Select
								value={form.apiKeyMode}
								onValueChange={(apiKeyMode) => {
									if (isApiKeyMode(apiKeyMode))
										setForm({ ...form, apiKeyMode });
								}}
							>
								<SelectTrigger id={keyModeId} className="w-full">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									{API_KEY_MODES.map((mode) => (
										<SelectItem key={mode.value} value={mode.value}>
											{mode.label}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						</Field>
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
				<Field
					id={modelsId}
					label="Models"
					error={errors.models}
					hint="Models offered in addition to the provider's list, one per line"
				>
					<Textarea
						id={modelsId}
						className="min-h-16 font-mono text-xs md:text-xs"
						spellCheck={false}
						value={form.models}
						onChange={(event) =>
							setForm({ ...form, models: event.target.value })
						}
					/>
				</Field>
				{connectionFields && (
					<Field
						id={headersId}
						label="Headers"
						error={errors.headers}
						hint="Extra request headers, one Name: value per line"
					>
						<Textarea
							id={headersId}
							className="min-h-16 font-mono text-xs md:text-xs"
							spellCheck={false}
							value={form.headers}
							onChange={(event) =>
								setForm({ ...form, headers: event.target.value })
							}
							{...invalidProps(headersId, errors.headers)}
						/>
					</Field>
				)}
			</div>
			<DialogFooter className="mb-0 items-center">
				{saveError !== null ? (
					<p role="alert" className="mr-auto text-xs text-destructive">
						{saveError}
					</p>
				) : (
					Object.keys(errors).length > 0 && (
						<p className="mr-auto text-xs text-destructive">
							Fix the highlighted fields first.
						</p>
					)
				)}
				<Button
					type="button"
					variant="outline"
					onClick={() => onOpenChange(false)}
				>
					Cancel
				</Button>
				<Button type="submit" disabled={saving}>
					Save
				</Button>
			</DialogFooter>
		</form>
	);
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
	return (
		<Dialog open onOpenChange={onOpenChange}>
			<DialogContent className="flex max-h-11/12 flex-col pb-0 sm:max-w-2xl">
				<DialogHeader>
					<DialogTitle>
						{existing === undefined
							? "Add provider"
							: `Edit ${providerLabel(existing.id, providers)}`}
					</DialogTitle>
					<DialogDescription>
						After saving, the model list is requested to check the connection.
					</DialogDescription>
				</DialogHeader>
				<ProviderFormBody
					existing={existing}
					takenIds={takenIds}
					onSaved={onSaved}
					onOpenChange={onOpenChange}
				/>
			</DialogContent>
		</Dialog>
	);
}
