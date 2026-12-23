import type { AppEvent } from "@caw/core/shared";
import type { QueryClient, QueryFilters } from "@tanstack/react-query";
import { queryKeys } from "./queries.ts";

// Events that arrive within this time of the first one are handled together.
export const REFRESH_DELAY_MS = 50;

// The mutation scope of a conversation's branch switches and posts. While one
// of them is queued, the cached active leaf may be ahead of the server's.
export function conversationScope(conversationId: string): { id: string } {
	return { id: `conversation:${conversationId}` };
}

export function queuedConversationChanges(
	queryClient: QueryClient,
	conversationId: string,
): number {
	const scope = conversationScope(conversationId);
	return queryClient.isMutating({
		predicate: (mutation) => mutation.options.scope?.id === scope.id,
	});
}

// Fetches the matching queries in use again. A running fetch is restarted,
// except for a first load (TanStack Query does not restart those) and the
// load of an infinite query's next page (which would be lost): they are
// followed by another fetch, as their response may be older than the change.
function refetch(queryClient: QueryClient, filters: QueryFilters) {
	for (const { queryKey, state } of queryClient
		.getQueryCache()
		.findAll(filters)) {
		const exact = { queryKey, exact: true };
		const loading =
			state.fetchStatus !== "idle" &&
			(state.data === undefined || state.fetchMeta?.fetchMore !== undefined);
		if (loading) {
			void queryClient
				.refetchQueries(exact, { cancelRefetch: false })
				.then(() => queryClient.invalidateQueries(exact));
		} else {
			void queryClient.invalidateQueries(exact);
		}
	}
}

export type AppEventRefresher = {
	// Fetches again what the event tells has changed.
	onEvent: (event: AppEvent) => void;
	// Fetches again everything that events tell about.
	refreshAll: () => void;
	// Checks the server again after the stream was dropped or refused.
	refreshHealth: () => void;
	dispose: () => void;
};

export function createAppEventRefresher(
	queryClient: QueryClient,
): AppEventRefresher {
	let events: AppEvent[] = [];
	let timer: ReturnType<typeof setTimeout> | undefined;
	// Conversations to fetch again once their queued changes have settled.
	const deferred = new Set<string>();

	const clearEvents = () => {
		events = [];
		clearTimeout(timer);
		timer = undefined;
	};

	const refreshConversation = (id: string) => {
		if (queuedConversationChanges(queryClient, id) > 0) {
			deferred.add(id);
			return;
		}
		deferred.delete(id);
		refetch(queryClient, { queryKey: queryKeys.conversation(id) });
	};

	const refreshConversationLists = () => {
		refetch(queryClient, { queryKey: queryKeys.conversationList });
		refetch(queryClient, { queryKey: queryKeys.trash });
		refetch(queryClient, { queryKey: queryKeys.projectConversationLists });
	};

	// The presets behind them may have changed, which no conversation tells.
	const refreshEffectiveSettings = () => {
		refetch(queryClient, {
			queryKey: queryKeys.conversationDetails,
			predicate: ({ queryKey }) => queryKey[3] === "effective-settings",
		});
	};

	const refreshConfig = () => {
		refetch(queryClient, { queryKey: queryKeys.configStatus });
		// Not the model lists and sign-in states below it.
		refetch(queryClient, { queryKey: queryKeys.providers, exact: true });
		refetch(queryClient, { queryKey: queryKeys.presets });
		refetch(queryClient, { queryKey: queryKeys.appSettings });
		refetch(queryClient, { queryKey: queryKeys.tools });
	};

	const flush = () => {
		const conversations = new Set<string>();
		const generations = new Set<string>();
		const providers = new Set<string>();
		const projects = new Set<string>();
		let lists = false;
		let config = false;
		for (const event of events) {
			switch (event.type) {
				case "conversation":
					lists = true;
					if (event.detail) conversations.add(event.id);
					break;
				case "generation":
					generations.add(event.id);
					break;
				case "config":
					config = true;
					break;
				case "chatgpt":
					providers.add(event.provider);
					break;
				case "project":
					projects.add(event.projectId);
					break;
			}
		}
		clearEvents();
		if (lists) refreshConversationLists();
		// Projects are ordered by their conversations' activity. Also the
		// projects in the trash (under the list's key), which show their
		// conversation counts.
		if (lists || projects.size > 0) {
			refetch(queryClient, { queryKey: queryKeys.projectList });
		}
		for (const id of projects) {
			refetch(queryClient, { queryKey: queryKeys.project(id) });
		}
		if (config || projects.size > 0) refreshEffectiveSettings();
		for (const id of conversations) refreshConversation(id);
		if (generations.size > 0) {
			refetch(queryClient, { queryKey: queryKeys.generationLists });
		}
		for (const id of generations) {
			refetch(queryClient, { queryKey: queryKeys.generation(id) });
		}
		if (config) refreshConfig();
		for (const name of providers) {
			refetch(queryClient, { queryKey: queryKeys.chatgptStatus(name) });
		}
	};

	const unsubscribe = queryClient.getMutationCache().subscribe(() => {
		for (const id of deferred) refreshConversation(id);
	});

	return {
		onEvent: (event) => {
			events.push(event);
			timer ??= setTimeout(flush, REFRESH_DELAY_MS);
		},
		refreshAll: () => {
			clearEvents();
			refetch(queryClient, { queryKey: queryKeys.health });
			refreshConversationLists();
			const details = queryClient
				.getQueryCache()
				.findAll({ queryKey: queryKeys.conversationDetails });
			const ids = details.map((query) => query.queryKey[2]);
			for (const id of new Set(ids)) {
				if (typeof id === "string") refreshConversation(id);
			}
			refetch(queryClient, { queryKey: queryKeys.generationLists });
			refetch(queryClient, { queryKey: queryKeys.projects });
			refreshConfig();
			refetch(queryClient, {
				queryKey: queryKeys.providers,
				predicate: ({ queryKey }) => queryKey[2] === "chatgpt",
			});
		},
		refreshHealth: () => {
			// Called over and over while the server is down: a running check is
			// left to finish, or it would never give a result.
			void queryClient.invalidateQueries(
				{ queryKey: queryKeys.health },
				{ cancelRefetch: false },
			);
		},
		dispose: () => {
			clearEvents();
			deferred.clear();
			unsubscribe();
		},
	};
}
