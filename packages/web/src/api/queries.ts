import {
	GenerationSettingsSchema,
	type Preset,
	PresetSettingsSchema,
	ToolInfoSchema,
} from "@caw/shared";
import {
	infiniteQueryOptions,
	keepPreviousData,
	type QueryKey,
	queryOptions,
} from "@tanstack/react-query";
import { ApiError, apiCall, client } from "./client.ts";
import {
	type GenerationListSearch,
	generationListParams,
} from "./generation-list.ts";
import type { LlmCall, SubmitKey } from "./types.ts";

const PAGE_SIZE = 50;
const TRASH_PAGE_SIZE = 200;
const SEARCH_PAGE_SIZE = 20;

export const queryKeys = {
	health: ["health"] as const,
	conversations: ["conversations"] as const,
	conversationList: ["conversations", "list"] as const,
	trash: ["conversations", "trash"] as const,
	conversationDetails: ["conversations", "detail"] as const,
	// Under the conversations so that changes to them refresh these too.
	projectConversationLists: ["conversations", "project"] as const,
	projectConversations: (projectId: string) =>
		["conversations", "project", projectId] as const,
	conversation: (id: string) => ["conversations", "detail", id] as const,
	appSettings: ["config", "app"] as const,
	configStatus: ["config", "status"] as const,
	// Under the conversation so that refreshing it refreshes these too.
	effectiveSettings: (id: string, parentId: string | null) =>
		["conversations", "detail", id, "effective-settings", parentId] as const,
	generationLists: ["generations", "list"] as const,
	generationList: (filters: GenerationListSearch) =>
		["generations", "list", filters] as const,
	generation: (id: string) => ["generations", id] as const,
	search: (q: string) => ["search", q] as const,
	generationRaw: (id: string, call: number) =>
		["generations", id, "raw", call] as const,
	generationContext: (id: string, call: number) =>
		["generations", id, "context", call] as const,
	generationTokens: (
		id: string,
		call: number,
		ended: boolean,
		reported: boolean,
	) => ["generations", id, "tokens", call, ended, reported] as const,
	providers: ["providers"] as const,
	providerModels: (id: string) => ["providers", id, "models"] as const,
	chatgptStatus: (id: string) => ["providers", id, "chatgpt"] as const,
	presets: ["presets"] as const,
	tools: ["tools"] as const,
	blobText: (hash: string) => ["blobs", hash, "text"] as const,
	projects: ["projects"] as const,
	projectList: ["projects", "list"] as const,
	// Under the project list so that refreshing it refreshes this too.
	projectTrash: ["projects", "list", "deleted"] as const,
	projectDetails: ["projects", "detail"] as const,
	project: (id: string) => ["projects", "detail", id] as const,
	// Under the project so that its event refreshes these too.
	projectDocuments: (projectId: string) =>
		["projects", "detail", projectId, "documents"] as const,
	projectDocument: (projectId: string, documentId: string) =>
		["projects", "detail", projectId, "documents", documentId] as const,
};

export const healthQuery = queryOptions({
	queryKey: queryKeys.health,
	queryFn: () => apiCall(client.api.health.$get()),
});

// A list read page by page. `fetchPage` is given no cursor for the first page.
function pagedQuery<
	TPage extends { nextCursor: string | null },
	TKey extends QueryKey,
>(queryKey: TKey, fetchPage: (cursor: string | undefined) => Promise<TPage>) {
	return infiniteQueryOptions({
		queryKey,
		queryFn: ({ pageParam }) =>
			fetchPage(pageParam === "" ? undefined : pageParam),
		initialPageParam: "",
		getNextPageParam: (page) => page.nextCursor ?? undefined,
	});
}

function conversationsQuery<TKey extends QueryKey>(
	queryKey: TKey,
	{
		pageSize,
		...filters
	}: { pageSize: number; state?: "deleted"; projectId?: string },
) {
	return pagedQuery(queryKey, (cursor) =>
		apiCall(
			client.api.conversations.$get({
				query: { ...filters, limit: String(pageSize), cursor },
			}),
		),
	);
}

export const conversationListQuery = conversationsQuery(
	queryKeys.conversationList,
	{ pageSize: PAGE_SIZE },
);

export const trashQuery = conversationsQuery(queryKeys.trash, {
	pageSize: TRASH_PAGE_SIZE,
	state: "deleted",
});

export function projectConversationsQuery(projectId: string) {
	return conversationsQuery(queryKeys.projectConversations(projectId), {
		pageSize: PAGE_SIZE,
		projectId,
	});
}

export function conversationQuery(id: string) {
	return queryOptions({
		queryKey: queryKeys.conversation(id),
		queryFn: () =>
			apiCall(client.api.conversations[":id"].$get({ param: { id } })),
	});
}

export const appSettingsQuery = queryOptions({
	queryKey: queryKeys.appSettings,
	queryFn: () => apiCall(client.api.config.app.$get()),
	staleTime: 60_000,
});

// The request makes the server re-read config.json, so fetching it on focus
// shows hand edits that the server's file watcher missed.
export const configStatusQuery = queryOptions({
	queryKey: queryKeys.configStatus,
	queryFn: () => apiCall(client.api.config.status.$get()),
	refetchOnWindowFocus: true,
});

export const DEFAULT_SUBMIT_KEY: SubmitKey = "mod+enter";

// Settings are parsed with the core schema so that they can be passed to the
// `@caw/shared` helpers (the RPC client types JSON values differently).

// parentId null asks for the root position.
export function effectiveSettingsQuery(
	conversationId: string,
	parentId: string | null,
) {
	return queryOptions({
		queryKey: queryKeys.effectiveSettings(conversationId, parentId),
		queryFn: async () => {
			const result = await apiCall(
				client.api.conversations[":id"]["effective-settings"].$get({
					param: { id: conversationId },
					query: { parentId: parentId ?? "" },
				}),
			);
			return {
				...result,
				settings: GenerationSettingsSchema.parse(result.settings),
			};
		},
	});
}

export function generationListQuery(filters: GenerationListSearch) {
	return pagedQuery(queryKeys.generationList(filters), (cursor) =>
		apiCall(
			client.api.generations.$get({
				query: generationListParams(filters, cursor),
			}),
		),
	);
}

// The previous query's results stay shown while the next one loads, so each
// page carries the query it was found with.
export function searchQuery(q: string) {
	return {
		...pagedQuery(queryKeys.search(q), async (cursor) => {
			const page = await apiCall(
				client.api.search.$get({
					query: { q, limit: String(SEARCH_PAGE_SIZE), cursor },
				}),
			);
			return { ...page, q };
		}),
		placeholderData: keepPreviousData,
	};
}

export function generationQuery(id: string) {
	return queryOptions({
		queryKey: queryKeys.generation(id),
		queryFn: async () => {
			const result = await apiCall(
				client.api.generations[":id"].$get({ param: { id } }),
			);
			return {
				...result,
				settings: GenerationSettingsSchema.parse(result.settings),
			};
		},
	});
}

export function generationRawQuery(id: string, call: number) {
	return queryOptions({
		queryKey: queryKeys.generationRaw(id, call),
		queryFn: () =>
			apiCall(
				client.api.generations[":id"].calls[":call"].raw.$get({
					param: { id, call: String(call) },
				}),
			),
	});
}

export function generationContextQuery(id: string, call: number) {
	return queryOptions({
		queryKey: queryKeys.generationContext(id, call),
		queryFn: () =>
			apiCall(
				client.api.generations[":id"].calls[":call"].context.$get({
					param: { id, call: String(call) },
				}),
			),
	});
}

// Fetched again once the call ends and once it reports its usage, when the
// estimates change (scaled to the reported counts, with the output).
export function generationTokensQuery(
	id: string,
	llmCall: Pick<LlmCall, "call" | "outputEnd" | "usage">,
) {
	const { call } = llmCall;
	return queryOptions({
		queryKey: queryKeys.generationTokens(
			id,
			call,
			llmCall.outputEnd !== null,
			llmCall.usage !== null,
		),
		queryFn: () =>
			apiCall(
				client.api.generations[":id"].calls[":call"].tokens.$get({
					param: { id, call: String(call) },
				}),
			),
	});
}

export const providersQuery = queryOptions({
	queryKey: queryKeys.providers,
	queryFn: () => apiCall(client.api.providers.$get()),
	staleTime: 60_000,
});

export function providerModelsQuery(id: string) {
	return queryOptions({
		queryKey: queryKeys.providerModels(id),
		queryFn: () =>
			apiCall(client.api.providers[":id"].models.$get({ param: { id } })),
		staleTime: 5 * 60_000,
		retry: false,
	});
}

export function chatgptStatusQuery(id: string) {
	return queryOptions({
		queryKey: queryKeys.chatgptStatus(id),
		queryFn: () =>
			apiCall(client.api.providers[":id"].chatgpt.$get({ param: { id } })),
	});
}

export const presetsQuery = queryOptions({
	queryKey: queryKeys.presets,
	queryFn: async (): Promise<Preset[]> => {
		const presets = await apiCall(client.api.presets.$get());
		return presets.map(({ id, name, settings }) => ({
			id,
			name,
			settings: PresetSettingsSchema.parse(settings),
		}));
	},
	staleTime: 60_000,
});

export const toolsQuery = queryOptions({
	queryKey: queryKeys.tools,
	queryFn: async () =>
		ToolInfoSchema.array().parse(await apiCall(client.api.tools.$get())),
	staleTime: 5 * 60_000,
});

// Blobs never change, so the text is kept for good.
export function blobTextQuery(hash: string) {
	return queryOptions({
		queryKey: queryKeys.blobText(hash),
		queryFn: async () => {
			const response = await client.api.blobs[":hash"].$get({
				param: { hash },
			});
			// Read as text whatever the media type (apiCall parses JSON).
			if (response.ok) return response.text();
			await apiCall(response);
			throw new ApiError(response.status, "http_error", response.statusText);
		},
		staleTime: Number.POSITIVE_INFINITY,
	});
}

// Every project, most recently active first (not paged).
export const projectListQuery = queryOptions({
	queryKey: queryKeys.projectList,
	queryFn: async () =>
		(await apiCall(client.api.projects.$get({ query: {} }))).items,
});

// The projects in the trash, most recently deleted first (not paged).
export const projectTrashQuery = queryOptions({
	queryKey: queryKeys.projectTrash,
	queryFn: async () =>
		(await apiCall(client.api.projects.$get({ query: { state: "deleted" } })))
			.items,
});

export function projectQuery(id: string) {
	return queryOptions({
		queryKey: queryKeys.project(id),
		queryFn: () => apiCall(client.api.projects[":id"].$get({ param: { id } })),
	});
}

// The project's documents by name, without their text.
export function projectDocumentsQuery(projectId: string) {
	return queryOptions({
		queryKey: queryKeys.projectDocuments(projectId),
		queryFn: async () =>
			(
				await apiCall(
					client.api.projects[":id"].documents.$get({
						param: { id: projectId },
					}),
				)
			).items,
	});
}

// A document with its extracted text.
export function projectDocumentQuery(projectId: string, documentId: string) {
	return queryOptions({
		queryKey: queryKeys.projectDocument(projectId, documentId),
		queryFn: () =>
			apiCall(
				client.api.projects[":id"].documents[":documentId"].$get({
					param: { id: projectId, documentId },
				}),
			),
	});
}
