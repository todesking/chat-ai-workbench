import {
	GenerationSettingsSchema,
	type Preset,
	PresetSettingsSchema,
} from "@caw/core/settings";
import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import { apiCall, client } from "./api.ts";
import type { SubmitKey } from "./api-types.ts";
import {
	type GenerationListSearch,
	generationListParams,
	hasRunningGeneration,
	LIST_REFETCH_MS,
} from "./generation-list.ts";

const PAGE_SIZE = 50;
const TRASH_PAGE_SIZE = 200;

export const queryKeys = {
	conversations: ["conversations"] as const,
	conversationList: ["conversations", "list"] as const,
	trash: ["conversations", "trash"] as const,
	conversation: (id: string) => ["conversations", "detail", id] as const,
	appSettings: ["config", "app"] as const,
	configStatus: ["config", "status"] as const,
	// Under the conversation so that refreshing it refreshes these too.
	effectiveSettings: (id: string, parentId: string | null) =>
		["conversations", "detail", id, "effective-settings", parentId] as const,
	generationList: (filters: GenerationListSearch) =>
		["generations", "list", filters] as const,
	generation: (id: string) => ["generations", id] as const,
	generationRaw: (id: string) => ["generations", id, "raw"] as const,
	generationInput: (id: string) => ["generations", id, "input"] as const,
	providers: ["providers"] as const,
	providerModels: (name: string) => ["providers", name, "models"] as const,
	presets: ["presets"] as const,
};

export const conversationListQuery = infiniteQueryOptions({
	queryKey: queryKeys.conversationList,
	queryFn: ({ pageParam }) =>
		apiCall(
			client.api.conversations.$get({
				query: {
					limit: String(PAGE_SIZE),
					...(pageParam === "" ? {} : { cursor: pageParam }),
				},
			}),
		),
	// "" requests the first page.
	initialPageParam: "",
	getNextPageParam: (page) => page.nextCursor ?? undefined,
});

// The list includes live conversations too; the trash shows the deleted ones.
export const trashQuery = infiniteQueryOptions({
	queryKey: queryKeys.trash,
	queryFn: ({ pageParam }) =>
		apiCall(
			client.api.conversations.$get({
				query: {
					limit: String(TRASH_PAGE_SIZE),
					includeDeleted: "true",
					...(pageParam === "" ? {} : { cursor: pageParam }),
				},
			}),
		),
	initialPageParam: "",
	getNextPageParam: (page) => page.nextCursor ?? undefined,
});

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

// Polled so that hand edits of config.json show up (and clear) without a
// reload; the request itself makes the server re-read the file.
export const configStatusQuery = queryOptions({
	queryKey: queryKeys.configStatus,
	queryFn: () => apiCall(client.api.config.status.$get()),
	refetchInterval: 10_000,
	refetchOnWindowFocus: true,
});

export const DEFAULT_SUBMIT_KEY: SubmitKey = "mod+enter";

// Settings are parsed with the core schema so that they can be passed to the
// `@caw/core/settings` helpers (the RPC client types JSON values differently).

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

// Polled while a listed generation is running.
export function generationListQuery(filters: GenerationListSearch) {
	return infiniteQueryOptions({
		queryKey: queryKeys.generationList(filters),
		queryFn: ({ pageParam }) =>
			apiCall(
				client.api.generations.$get({
					query: generationListParams(filters, pageParam),
				}),
			),
		initialPageParam: "",
		getNextPageParam: (page) => page.nextCursor ?? undefined,
		refetchInterval: (query) =>
			hasRunningGeneration(query.state.data?.pages) ? LIST_REFETCH_MS : false,
	});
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

export function generationRawQuery(id: string) {
	return queryOptions({
		queryKey: queryKeys.generationRaw(id),
		queryFn: () =>
			apiCall(client.api.generations[":id"].raw.$get({ param: { id } })),
	});
}

export function generationInputQuery(id: string) {
	return queryOptions({
		queryKey: queryKeys.generationInput(id),
		queryFn: () =>
			apiCall(client.api.generations[":id"].input.$get({ param: { id } })),
	});
}

export const providersQuery = queryOptions({
	queryKey: queryKeys.providers,
	queryFn: () => apiCall(client.api.providers.$get()),
	staleTime: 60_000,
});

export function providerModelsQuery(name: string) {
	return queryOptions({
		queryKey: queryKeys.providerModels(name),
		queryFn: () =>
			apiCall(client.api.providers[":name"].models.$get({ param: { name } })),
		staleTime: 5 * 60_000,
		retry: false,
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
