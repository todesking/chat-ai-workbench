import {
	type JsonObject,
	type PresetSettings,
	ToolInfoSchema,
} from "@caw/shared";
import {
	type MutationFunctionContext,
	mutationOptions,
} from "@tanstack/react-query";
import { type Change, invalidateChanged } from "./changed-queries.ts";
import { ApiError, apiCall, client } from "./client.ts";
import {
	appSettingsQuery,
	projectDocumentQuery,
	queryKeys,
	toolsQuery,
} from "./queries.ts";
import type {
	AppSettingsPatch,
	ConversationDetail,
	ProjectDocumentDetail,
	ProjectDocumentPatch,
	ProjectPatch,
} from "./types.ts";

// The operations that change the server's data, but for those of a chat
// (`chat-api.ts`), and the saving of a provider and its sign-in, which are kept
// out of the mutation cache.
//
// Spread the options to add what a page does afterwards in `onSuccess`,
// `onError` or `onMutate`. `onSettled` is taken: it fetches again what has
// changed, also after a failure, whose response alone may have been lost. What
// is written to the cache is written in `mutationFn`.

// An `onSettled` that fetches again what `changeOf` tells. With `wait`, the
// mutation is pending until that is done.
function refresh<TVariables>(
	changeOf: (variables: TVariables) => Change,
	{ wait = false }: { wait?: boolean } = {},
) {
	return async (
		_data: unknown,
		_error: unknown,
		variables: TVariables,
		_onMutateResult: unknown,
		{ client: queryClient }: MutationFunctionContext,
	) => {
		const refetched = invalidateChanged(queryClient, changeOf(variables));
		if (wait) await refetched;
	};
}

const conversationChange = (id: string): Change => ({
	type: "conversation",
	id,
	detail: true,
});

const projectChange = (projectId: string): Change => ({
	type: "project",
	projectId,
});

const projectWithConversations = (projectId: string): Change => ({
	type: "project-with-conversations",
	projectId,
});

const configChange = (): Change => ({ type: "config" });

export const deleteConversation = mutationOptions({
	mutationFn: ({ id }: { id: string }) =>
		apiCall(client.api.conversations[":id"].$delete({ param: { id } })),
	onSettled: refresh(({ id }) => conversationChange(id)),
});

export const restoreConversation = mutationOptions({
	mutationKey: ["restore-conversation"],
	mutationFn: ({ id }: { id: string }) =>
		apiCall(client.api.conversations[":id"].restore.$post({ param: { id } })),
	onSettled: refresh(({ id }) => conversationChange(id), { wait: true }),
});

export const purgeConversation = mutationOptions({
	mutationKey: ["purge-conversation"],
	mutationFn: async ({ id }: { id: string }, { client: queryClient }) => {
		await apiCall(
			client.api.conversations[":id"].purge.$post({ param: { id } }),
		);
		queryClient.removeQueries({ queryKey: queryKeys.conversation(id) });
	},
	onSettled: refresh(({ id }) => conversationChange(id), { wait: true }),
});

// Moves a conversation into a project, or out of any with null.
export const moveConversation = mutationOptions({
	mutationFn: ({ id, projectId }: { id: string; projectId: string | null }) =>
		apiCall(
			client.api.conversations[":id"].$patch({
				param: { id },
				json: { projectId },
			}),
		),
	onSettled: refresh(({ id }) => conversationChange(id)),
});

export const renameConversation = mutationOptions({
	mutationFn: ({ id, title }: { id: string; title: string }) =>
		apiCall(
			client.api.conversations[":id"].$patch({
				param: { id },
				json: { title },
			}),
		),
	onSettled: refresh(({ id }) => conversationChange(id)),
});

export const markConversationSeen = mutationOptions({
	mutationFn: async (id: string, { client: queryClient }) => {
		await apiCall(
			client.api.conversations[":id"].seen.$post({ param: { id } }),
		);
		// So that the next unseen result is noticed.
		queryClient.setQueryData<ConversationDetail>(
			queryKeys.conversation(id),
			(old) => (old === undefined ? old : { ...old, unseenResult: null }),
		);
	},
	onSettled: refresh((id) => ({ type: "conversation", id, detail: false })),
});

// Starts a generation, whose end changes the title.
export const regenerateTitle = mutationOptions({
	mutationFn: ({ id }: { id: string }) =>
		apiCall(
			client.api.conversations[":id"]["title-generations"].$post({
				param: { id },
			}),
		),
	onSettled: (
		generation,
		_error,
		{ id: conversationId },
		_onMutateResult,
		context,
	) => {
		if (generation === undefined) return;
		void invalidateChanged(context.client, {
			type: "generation",
			id: generation.id,
			conversationId,
		});
	},
});

export const createProject = mutationOptions({
	mutationFn: async (name: string, { client: queryClient }) => {
		const project = await apiCall(
			client.api.projects.$post({ json: { name } }),
		);
		queryClient.setQueryData(queryKeys.project(project.id), project);
		return project;
	},
	onSettled: (project, _error, _name, _onMutateResult, context) => {
		if (project === undefined) return;
		void invalidateChanged(context.client, projectChange(project.id));
	},
});

export const updateProject = mutationOptions({
	mutationFn: async (
		{ id, patch }: { id: string; patch: ProjectPatch },
		{ client: queryClient },
	) => {
		const project = await apiCall(
			client.api.projects[":id"].$patch({ param: { id }, json: patch }),
		);
		queryClient.setQueryData(queryKeys.project(id), project);
		return project;
	},
	onSettled: refresh(({ id }) => projectChange(id)),
});

// Moves a project to the trash with its conversations.
export const deleteProject = mutationOptions({
	mutationFn: (id: string) =>
		apiCall(client.api.projects[":id"].$delete({ param: { id } })),
	onSettled: refresh(projectWithConversations),
});

export const restoreProject = mutationOptions({
	mutationKey: ["restore-project"],
	mutationFn: async ({ id }: { id: string }, { client: queryClient }) => {
		const project = await apiCall(
			client.api.projects[":id"].restore.$post({ param: { id } }),
		);
		queryClient.setQueryData(queryKeys.project(id), project);
		return project;
	},
	onSettled: refresh(({ id }) => projectWithConversations(id)),
});

export const purgeProject = mutationOptions({
	mutationKey: ["purge-project"],
	mutationFn: async ({ id }: { id: string }, { client: queryClient }) => {
		await apiCall(client.api.projects[":id"].purge.$post({ param: { id } }));
		queryClient.removeQueries({ queryKey: queryKeys.project(id) });
	},
	onSettled: refresh(({ id }) => projectWithConversations(id), { wait: true }),
});

// Creates an empty text document.
export const createProjectDocument = mutationOptions({
	mutationFn: async (
		{ projectId, name }: { projectId: string; name: string },
		{ client: queryClient },
	) => {
		const document = await apiCall(
			client.api.projects[":id"].documents.$post({
				param: { id: projectId },
				json: { name, text: "" },
			}),
		);
		queryClient.setQueryData(
			projectDocumentQuery(projectId, document.id).queryKey,
			{ ...document, text: "" },
		);
		return document;
	},
	onSettled: refresh(({ projectId }) => projectChange(projectId)),
});

export const uploadProjectDocument = mutationOptions({
	mutationFn: ({ projectId, file }: { projectId: string; file: File }) =>
		apiCall(
			client.api.projects[":id"].documents.upload.$post({
				param: { id: projectId },
				form: { file },
			}),
		),
	onSettled: refresh(({ projectId }) => projectChange(projectId)),
});

type DocumentId = { projectId: string; documentId: string };

export const updateProjectDocument = mutationOptions({
	mutationFn: async (
		{
			projectId,
			documentId,
			patch,
		}: DocumentId & { patch: ProjectDocumentPatch },
		{ client: queryClient },
	) => {
		const document = await apiCall(
			client.api.projects[":id"].documents[":documentId"].$patch({
				param: { id: projectId, documentId },
				json: patch,
			}),
		);
		queryClient.setQueryData<ProjectDocumentDetail>(
			queryKeys.projectDocument(projectId, documentId),
			(current) => current && { ...document, text: patch.text ?? current.text },
		);
		return document;
	},
	onSettled: refresh(({ projectId }) => projectChange(projectId)),
});

export const deleteProjectDocument = mutationOptions({
	mutationFn: async (
		{ projectId, documentId }: DocumentId,
		{ client: queryClient },
	) => {
		await apiCall(
			client.api.projects[":id"].documents[":documentId"].$delete({
				param: { id: projectId, documentId },
			}),
		);
		queryClient.removeQueries({
			queryKey: queryKeys.projectDocument(projectId, documentId),
		});
	},
	onSettled: refresh(({ projectId }) => projectChange(projectId)),
});

// Creates a preset, or changes the one with `id`.
export const savePreset = mutationOptions({
	mutationFn: async ({
		id,
		name,
		settings,
	}: {
		id: string | undefined;
		name: string;
		settings: PresetSettings;
	}) => {
		if (id === undefined) {
			return apiCall(client.api.presets.$post({ json: { name, settings } }));
		}
		return apiCall(
			client.api.presets[":id"].$patch({
				param: { id },
				json: { name, settings },
			}),
		);
	},
	onSettled: refresh(configChange),
});

export const updateAppSettings = mutationOptions({
	mutationFn: async (patch: AppSettingsPatch, { client: queryClient }) => {
		const settings = await apiCall(
			client.api.config.app.$patch({ json: patch }),
		);
		queryClient.setQueryData(queryKeys.appSettings, settings);
		return settings;
	},
	onSettled: refresh(configChange),
});

// References to the preset are cleared first: a failure in between leaves the
// preset in place and nothing pointing at a missing one.
export const deletePreset = mutationOptions({
	mutationFn: async (id: string, { client: queryClient }) => {
		const settings = await queryClient.ensureQueryData(appSettingsQuery);
		const patch: AppSettingsPatch = {};
		if (settings.defaultPresetId === id) patch.defaultPresetId = null;
		if (settings.titleGeneration?.presetId === id) patch.titleGeneration = null;
		if (Object.keys(patch).length > 0) {
			const updated = await apiCall(
				client.api.config.app.$patch({ json: patch }),
			);
			queryClient.setQueryData(queryKeys.appSettings, updated);
		}
		try {
			await apiCall(client.api.presets[":id"].$delete({ param: { id } }));
		} catch (error) {
			// Already deleted, e.g. by an attempt whose response was lost.
			if (!(error instanceof ApiError && error.hasCode("not_found"))) {
				throw error;
			}
		}
	},
	onSettled: refresh(configChange, { wait: true }),
});

export const deleteProvider = mutationOptions({
	mutationFn: async (id: string, { client: queryClient }) => {
		await apiCall(client.api.providers[":id"].$delete({ param: { id } }));
		queryClient.removeQueries({ queryKey: queryKeys.providerModels(id) });
		queryClient.removeQueries({ queryKey: queryKeys.chatgptStatus(id) });
	},
	onSettled: refresh(configChange, { wait: true }),
});

// Sets the default options of a tool.
export const updateToolOptions = mutationOptions({
	mutationFn: async (
		{ name, options }: { name: string; options: JsonObject },
		{ client: queryClient },
	) => {
		const updated = ToolInfoSchema.parse(
			await apiCall(
				client.api.tools[":name"].options.$put({
					param: { name },
					json: options,
				}),
			),
		);
		queryClient.setQueryData(toolsQuery.queryKey, (tools) =>
			tools?.map((tool) => (tool.name === updated.name ? updated : tool)),
		);
	},
	onSettled: refresh(configChange),
});

export const createBackup = mutationOptions({
	mutationFn: () => apiCall(client.api.backup.$post()),
});
