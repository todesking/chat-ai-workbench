import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { LoadError } from "../../components/common/load-error.tsx";
import { Page, Placeholder, Section } from "../../components/common/page.tsx";
import { SelectField } from "../../components/common/select-field.tsx";
import { Button } from "../../components/ui/button.tsx";
import { apiCall, client } from "../../lib/api.ts";
import type { SubmitKey } from "../../lib/api-types.ts";
import {
	appSettingsQuery,
	configStatusQuery,
	queryKeys,
} from "../../lib/queries.ts";

const SUBMIT_KEYS = [
	{ value: "mod+enter", label: "Cmd/Ctrl+Enter (Enter for a new line)" },
	{ value: "enter", label: "Enter (Shift+Enter for a new line)" },
] as const satisfies readonly { value: SubmitKey; label: string }[];

function SubmitKeySetting() {
	const queryClient = useQueryClient();
	const settings = useQuery(appSettingsQuery);
	const update = useMutation({
		mutationFn: (submitKey: SubmitKey) =>
			apiCall(client.api.config.app.$patch({ json: { ui: { submitKey } } })),
		onSuccess: (updated) => {
			queryClient.setQueryData(queryKeys.appSettings, updated);
		},
	});
	if (settings.isPending) return <Placeholder>Loading...</Placeholder>;
	const loadError = (
		<LoadError message="Could not load the settings" error={settings.error} />
	);
	if (settings.data === undefined) return loadError;
	return (
		<>
			{loadError}
			<SelectField
				label="Send messages with"
				className="sm:w-80"
				options={SUBMIT_KEYS}
				value={settings.data.ui.submitKey}
				disabled={update.isPending}
				onChange={(submitKey) => update.mutate(submitKey)}
			/>
		</>
	);
}

function Backup() {
	const backup = useMutation({
		mutationFn: () => apiCall(client.api.backup.$post()),
		meta: { suppressErrorToast: true },
	});
	return (
		<div className="flex flex-col items-start gap-2">
			<Button
				type="button"
				variant="outline"
				disabled={backup.isPending}
				onClick={() => backup.mutate()}
			>
				{backup.isPending ? "Backing up..." : "Back up now"}
			</Button>
			{backup.isSuccess && (
				<p role="status" className="text-sm">
					Backup created:{" "}
					<code className="font-mono text-xs break-all">
						{backup.data.path}
					</code>
				</p>
			)}
			{backup.isError && (
				<p role="alert" className="text-sm text-destructive">
					Backup failed: {backup.error.message}
				</p>
			)}
		</div>
	);
}

function ConfigFile() {
	const status = useQuery(configStatusQuery);
	if (status.data === undefined) return null;
	return (
		<p className="text-sm">
			<code className="font-mono text-xs break-all">
				{status.data.configPath}
			</code>
		</p>
	);
}

export function GeneralPage() {
	return (
		<Page title="General">
			<Section title="Composer">
				<SubmitKeySetting />
			</Section>
			<Section
				title="Backup"
				description="Writes a copy of the database into the backups directory."
			>
				<Backup />
			</Section>
			<Section
				title="Configuration file"
				description="Providers, presets and these settings are stored here; the file can also be edited by hand."
			>
				<ConfigFile />
			</Section>
		</Page>
	);
}
