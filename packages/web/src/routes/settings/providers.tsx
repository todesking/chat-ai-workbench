import { hasConnectionFields } from "@caw/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useState } from "react";
import { ConfirmDialog } from "../../components/common/confirm-dialog.tsx";
import { LoadError } from "../../components/common/load-error.tsx";
import { Page, Placeholder } from "../../components/common/page.tsx";
import { ChatGptSignIn } from "../../components/settings/chatgpt-sign-in.tsx";
import { ProviderDialog } from "../../components/settings/provider-dialog.tsx";
import { Button } from "../../components/ui/button.tsx";
import { type ApiError, apiCall, client } from "../../lib/api.ts";
import type { Provider } from "../../lib/api-types.ts";
import { countLabel } from "../../lib/format.ts";
import { describeApiKey, providerTypeLabel } from "../../lib/provider-form.ts";
import { providerLabel } from "../../lib/provider-names.ts";
import {
	chatgptStatusQuery,
	providerModelsQuery,
	providersQuery,
	queryKeys,
} from "../../lib/queries.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

function connectionError(error: ApiError): {
	message: string;
	response: string | undefined;
} {
	const details = isRecord(error.details) ? error.details : {};
	const status =
		typeof details.status === "number" ? `HTTP ${details.status}: ` : "";
	return {
		message: `${status}${error.message}`,
		response:
			details.response === undefined
				? undefined
				: typeof details.response === "string"
					? details.response
					: JSON.stringify(details.response, null, 2),
	};
}

function ConnectionStatus({ id, label }: { id: string; label: string }) {
	// Only fetched on request (and after saving).
	const models = useQuery({ ...providerModelsQuery(id), enabled: false });
	let status = (
		<span className="text-muted-foreground">Connection not checked</span>
	);
	if (models.isFetching) {
		status = (
			<span className="text-muted-foreground">Checking the connection...</span>
		);
	} else if (models.isError) {
		const { message, response } = connectionError(models.error);
		status = (
			<span className="flex min-w-0 flex-col gap-1 text-destructive">
				<span>Connection failed: {message}</span>
				{response !== undefined && (
					<details className="text-muted-foreground">
						<summary className="cursor-pointer">Response</summary>
						<pre className="max-h-40 overflow-auto font-mono whitespace-pre-wrap">
							{response}
						</pre>
					</details>
				)}
			</span>
		);
	} else if (models.data !== undefined) {
		const count = models.data.models.length;
		status = (
			<span className="text-success">
				Connected: {countLabel(count, "model")} available
			</span>
		);
	}
	return (
		<div
			role="status"
			aria-label={`Connection of ${label}`}
			className="flex items-start justify-between gap-2 text-xs"
		>
			{status}
			<Button
				type="button"
				variant="outline"
				size="xs"
				disabled={models.isFetching}
				onClick={() => void models.refetch()}
			>
				Test connection
			</Button>
		</div>
	);
}

function ProviderItem({
	provider,
	label,
	onEdit,
	onDelete,
	onSignedIn,
	onSignedOut,
}: {
	provider: Provider;
	// The display name, with the ID when another provider has the same name.
	label: string;
	onEdit: () => void;
	onDelete: () => void;
	onSignedIn: () => void;
	onSignedOut: () => void;
}) {
	const headers = Object.keys(provider.headers ?? {});
	const chatgpt = !hasConnectionFields(provider.type);
	const models = provider.models ?? [];
	return (
		<li
			aria-label={label}
			className="flex flex-col gap-3 rounded-lg border border-border p-4"
		>
			<div className="flex items-start justify-between gap-2">
				<div className="flex min-w-0 flex-col">
					<span className="truncate font-medium">
						{provider.name ?? provider.id}
					</span>
					<span className="truncate text-xs text-muted-foreground">
						{provider.name !== null && `ID: ${provider.id} · `}
						{providerTypeLabel(provider.type)}
						{provider.baseURL !== undefined && ` · ${provider.baseURL}`}
					</span>
				</div>
				<div className="flex shrink-0 gap-1">
					<Button type="button" variant="outline" size="sm" onClick={onEdit}>
						Edit
					</Button>
					<Button
						type="button"
						variant="destructive"
						size="sm"
						onClick={onDelete}
					>
						Delete
					</Button>
				</div>
			</div>
			{(!chatgpt || models.length > 0) && (
				<dl className="grid grid-cols-4 gap-x-3 gap-y-1 text-xs">
					{!chatgpt && (
						<>
							<dt className="text-muted-foreground">API key</dt>
							<dd className="col-span-3">{describeApiKey(provider)}</dd>
						</>
					)}
					{models.length > 0 && (
						<>
							<dt className="text-muted-foreground">Models</dt>
							<dd className="col-span-3 break-all">{models.join(", ")}</dd>
						</>
					)}
					{headers.length > 0 && (
						<>
							<dt className="text-muted-foreground">Headers</dt>
							<dd className="col-span-3 break-all">{headers.join(", ")}</dd>
						</>
					)}
				</dl>
			)}
			{chatgpt && (
				<ChatGptSignIn
					id={provider.id}
					label={label}
					onSignedIn={onSignedIn}
					onSignedOut={onSignedOut}
				/>
			)}
			<ConnectionStatus id={provider.id} label={label} />
		</li>
	);
}

type Editing = { kind: "add" } | { kind: "edit"; provider: Provider };

export function ProvidersPage() {
	const queryClient = useQueryClient();
	const providers = useQuery(providersQuery);
	const [editing, setEditing] = useState<Editing | null>(null);
	const [deleting, setDeleting] = useState<Provider | null>(null);
	const list = providers.data ?? [];

	const checkConnection = async (id: string) => {
		const key = queryKeys.providerModels(id);
		await queryClient.resetQueries({ queryKey: key, exact: true });
		// The result is shown from the query's state.
		await queryClient
			.fetchQuery(providerModelsQuery(id))
			.catch(() => undefined);
	};

	const forgetConnection = (id: string) => {
		void queryClient.resetQueries({
			queryKey: queryKeys.providerModels(id),
			exact: true,
		});
	};

	const onSaved = async (saved: Provider) => {
		void queryClient.invalidateQueries({
			queryKey: queryKeys.providers,
			exact: true,
		});
		const statusKey = queryKeys.chatgptStatus(saved.id);
		if (hasConnectionFields(saved.type)) {
			queryClient.removeQueries({ queryKey: statusKey, exact: true });
		} else {
			// The model list needs a sign-in; the sign-in checks the connection.
			const status = await queryClient
				.fetchQuery({ ...chatgptStatusQuery(saved.id), staleTime: 0 })
				.catch(() => undefined);
			if (status?.status !== "signed-in") {
				forgetConnection(saved.id);
				return;
			}
		}
		await checkConnection(saved.id);
	};

	const deleteProvider = async (provider: Provider) => {
		await apiCall(
			client.api.providers[":id"].$delete({
				param: { id: provider.id },
			}),
		);
		queryClient.removeQueries({
			queryKey: queryKeys.providerModels(provider.id),
		});
		queryClient.removeQueries({
			queryKey: queryKeys.chatgptStatus(provider.id),
		});
		await queryClient.invalidateQueries({
			queryKey: queryKeys.providers,
			exact: true,
		});
	};

	return (
		<Page
			title="Providers"
			description="LLM providers and how their API keys are obtained."
			actions={
				<Button type="button" onClick={() => setEditing({ kind: "add" })}>
					<Plus />
					Add provider
				</Button>
			}
		>
			<LoadError
				message="Could not load the providers"
				error={providers.error}
			/>
			{providers.isPending ? (
				<Placeholder>Loading...</Placeholder>
			) : providers.data === undefined ? null : list.length === 0 ? (
				<Placeholder>No providers yet. Add one to start chatting.</Placeholder>
			) : (
				<ul aria-label="Providers" className="flex flex-col gap-3">
					{list.map((provider) => (
						<ProviderItem
							key={provider.id}
							provider={provider}
							label={providerLabel(provider.id, list)}
							onEdit={() => setEditing({ kind: "edit", provider })}
							onDelete={() => setDeleting(provider)}
							onSignedIn={() => void checkConnection(provider.id)}
							onSignedOut={() => forgetConnection(provider.id)}
						/>
					))}
				</ul>
			)}
			{editing !== null && (
				<ProviderDialog
					existing={editing.kind === "edit" ? editing.provider : undefined}
					providers={list}
					onSaved={(saved) => void onSaved(saved)}
					onOpenChange={(open) => {
						if (!open) setEditing(null);
					}}
				/>
			)}
			{deleting !== null && (
				<ConfirmDialog
					title={`Delete ${providerLabel(deleting.id, list)}?`}
					description="Presets and conversations that use this provider are kept, but generating with them fails until a provider with the same ID is added."
					confirmLabel="Delete"
					onConfirm={() => deleteProvider(deleting)}
					onOpenChange={(open) => {
						if (!open) setDeleting(null);
					}}
				/>
			)}
		</Page>
	);
}
