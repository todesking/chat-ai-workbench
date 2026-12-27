import type { AppEvent } from "@caw/shared";
import type { QueryClient } from "@tanstack/react-query";
import {
	CONFIG_QUERIES,
	CONVERSATION_LISTS,
	invalidateChanged,
	refetchMatching,
} from "./changed-queries.ts";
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

	// Whether the conversation has to wait for its queued changes.
	const defer = (id: string): boolean => {
		const queued = queuedConversationChanges(queryClient, id) > 0;
		if (queued) deferred.add(id);
		else deferred.delete(id);
		return queued;
	};

	const refreshConversation = (id: string) => {
		if (defer(id)) return;
		void refetchMatching(queryClient, [
			{ queryKey: queryKeys.conversation(id) },
		]);
	};

	const flush = () => {
		const changes = events.map((event) =>
			event.type === "conversation" && event.detail && defer(event.id)
				? { ...event, detail: false }
				: event,
		);
		clearEvents();
		void invalidateChanged(queryClient, ...changes);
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
			void refetchMatching(queryClient, [
				{ queryKey: queryKeys.health },
				...CONVERSATION_LISTS,
				{ queryKey: queryKeys.searches },
				{ queryKey: queryKeys.generationLists },
				{ queryKey: queryKeys.projects },
				...CONFIG_QUERIES,
				{
					queryKey: queryKeys.providers,
					predicate: ({ queryKey }) => queryKey[2] === "chatgpt",
				},
			]);
			const details = queryClient
				.getQueryCache()
				.findAll({ queryKey: queryKeys.conversationDetails });
			const ids = details.map((query) => query.queryKey[2]);
			for (const id of new Set(ids)) {
				if (typeof id === "string") refreshConversation(id);
			}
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
