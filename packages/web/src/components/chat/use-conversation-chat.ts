import type { JsonObject } from "@caw/core/settings";
import {
	type QueryClient,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import type {
	ConversationDetail,
	Message,
	PostMessagesBody,
} from "../../lib/api-types.ts";
import {
	abortGeneration,
	addPostedMessages,
	editMessageBody,
	type GenerateRequest,
	postMessages,
	regenerateBody,
	sameSettingsRegenerateBody,
	setActiveLeaf,
	userMessageBody,
} from "../../lib/chat-api.ts";
import {
	childrenByParent,
	leafAfterSwitch,
	visiblePath,
} from "../../lib/conversation-tree.ts";
import {
	conversationQuery,
	effectiveSettingsQuery,
	queryKeys,
} from "../../lib/queries.ts";
import { generateRequest } from "../../lib/settings-form.ts";
import type { SiblingNavigation } from "./message-view.tsx";
import {
	type GenerationEndHandler,
	useGenerationStreams,
} from "./use-generation-streams.ts";

export const TITLE_POLL_INTERVAL_MS = 2000;
export const TITLE_POLL_TIMEOUT_MS = 30_000;

// Refreshes the conversation list once the conversation gets a title.
function useListRefreshOnTitle(queryClient: QueryClient, title: string | null) {
	const previousTitle = useRef(title);
	useEffect(() => {
		if (previousTitle.current === null && title !== null) {
			void queryClient.invalidateQueries({
				queryKey: queryKeys.conversationList,
			});
		}
		previousTitle.current = title;
	}, [title, queryClient]);
}

// The state of a conversation page and the operations on it. `messageId` is
// the `?m=` focus; `onActiveLeafChange` runs when a post or a branch switch
// moves the active leaf.
export function useConversationChat(
	conversationId: string,
	messageId: string | undefined,
	{ onActiveLeafChange }: { onActiveLeafChange?: () => void } = {},
) {
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const [titleDeadline, setTitleDeadline] = useState<number | null>(null);
	// Unsent changes to the generation settings, kept as a merge patch so
	// that they follow branch switches.
	const [settingsPatch, setSettingsPatch] = useState<JsonObject>({});

	const conversation = useQuery({
		...conversationQuery(conversationId),
		refetchInterval: (query) =>
			titleDeadline !== null &&
			query.state.data?.title === null &&
			Date.now() < titleDeadline
				? TITLE_POLL_INTERVAL_MS
				: false,
	});

	const path = useMemo(
		() =>
			conversation.data === undefined
				? []
				: visiblePath(
						conversation.data.messages,
						conversation.data.activeLeafId,
						messageId,
					),
		[conversation.data, messageId],
	);
	const children = useMemo(
		() => childrenByParent(conversation.data?.messages ?? []),
		[conversation.data],
	);
	const byId = useMemo(
		() => new Map(conversation.data?.messages.map((m) => [m.id, m])),
		[conversation.data],
	);

	const streamingIds = path.flatMap((message) =>
		message.role === "assistant" &&
		message.status === "streaming" &&
		message.generationId !== null
			? [message.generationId]
			: [],
	);

	const refresh = () => {
		void queryClient.invalidateQueries({
			queryKey: queryKeys.conversation(conversationId),
		});
		void queryClient.invalidateQueries({
			queryKey: queryKeys.conversationList,
		});
	};

	const onStreamEnd: GenerationEndHandler = (_id, _reason, lastEvent) => {
		const current = queryClient.getQueryData<ConversationDetail>(
			queryKeys.conversation(conversationId),
		);
		// Titles are generated after the first reply; poll until one appears.
		if (lastEvent?.type === "finished" && current?.title === null) {
			setTitleDeadline(Date.now() + TITLE_POLL_TIMEOUT_MS);
		}
		refresh();
	};
	const live = useGenerationStreams(streamingIds, onStreamEnd);

	useListRefreshOnTitle(queryClient, conversation.data?.title ?? null);

	const leaf = path.at(-1);
	const effective = useQuery({
		...effectiveSettingsQuery(conversationId, leaf?.id ?? null),
		enabled: conversation.data !== undefined,
	});
	const leafLive =
		leaf?.generationId == null ? undefined : live[leaf.generationId];
	const generatingId =
		leaf?.role === "assistant" &&
		leaf.status === "streaming" &&
		leaf.generationId !== null &&
		(leafLive === undefined || leafLive.status === "streaming")
			? leaf.generationId
			: null;

	// `?m=` overrides the active leaf, so drop it once the active leaf moves.
	const clearFocus = () => {
		if (messageId === undefined) return;
		void navigate({
			to: "/c/$conversationId",
			params: { conversationId },
			search: {},
			replace: true,
		});
	};

	// A function body is resolved first, so that failing to build the request
	// is shown like a failed post.
	const post = useMutation({
		mutationFn: async (
			body: PostMessagesBody | (() => Promise<PostMessagesBody>),
		) =>
			postMessages(
				conversationId,
				typeof body === "function" ? await body() : body,
			),
		onSuccess: (result) => {
			addPostedMessages(queryClient, conversationId, result);
			void queryClient.invalidateQueries({
				queryKey: queryKeys.conversationList,
			});
			onActiveLeafChange?.();
			clearFocus();
		},
	});

	const switchKey = ["switch-branch", conversationId];
	const switchBranch = useMutation({
		mutationKey: switchKey,
		mutationFn: (leafId: string) => setActiveLeaf(conversationId, leafId),
		onMutate: async (leafId) => {
			const key = queryKeys.conversation(conversationId);
			await queryClient.cancelQueries({ queryKey: key });
			queryClient.setQueryData<ConversationDetail>(key, (old) =>
				old === undefined ? old : { ...old, activeLeafId: leafId },
			);
			onActiveLeafChange?.();
			clearFocus();
		},
		// Refetch once the last switch settles so that a refetch which raced
		// with the PATCH cannot leave a stale active leaf behind.
		onSettled: () => {
			if (queryClient.isMutating({ mutationKey: switchKey }) > 1) return;
			void queryClient.invalidateQueries({
				queryKey: queryKeys.conversation(conversationId),
			});
		},
	});

	const selectSibling = (siblings: readonly Message[], index: number) => {
		const target = siblings[index];
		if (target === undefined || conversation.data === undefined) return;
		const leafId = leafAfterSwitch(conversation.data.messages, target.id);
		if (leafId !== undefined) switchBranch.mutate(leafId);
	};

	const stopMutation = useMutation({
		mutationFn: abortGeneration,
		onSettled: refresh,
	});

	return {
		conversation,
		path,
		leafLive,
		generatingId,
		posting: post.isPending,
		effective,
		settingsPatch,
		setSettingsPatch,
		liveOf: (message: Message) =>
			message.generationId === null ? undefined : live[message.generationId],
		parentOf: (message: Message) =>
			message.parentId === null ? undefined : byId.get(message.parentId),
		siblingNavigation: (message: Message): SiblingNavigation => {
			const siblings = children.get(message.parentId) ?? [];
			const index = siblings.findIndex((s) => s.id === message.id);
			return {
				index,
				count: siblings.length,
				onSelect: (next: number) => selectSibling(siblings, next),
			};
		},
		send: async (text: string) => {
			await post.mutateAsync(
				userMessageBody(leaf?.id ?? null, text, generateRequest(settingsPatch)),
			);
			setSettingsPatch({});
		},
		submitEdit: (message: Message, text: string) =>
			post.mutateAsync(editMessageBody(message, text)),
		regenerate: (target: Message & { parentId: string }) =>
			post.mutate(() =>
				sameSettingsRegenerateBody(queryClient, conversationId, target),
			),
		regenerateWithSettings: (
			target: { parentId: string },
			generate: GenerateRequest,
		) => post.mutateAsync(regenerateBody(target, generate)),
		stopping: stopMutation.isPending,
		stop: () => {
			if (generatingId !== null) stopMutation.mutate(generatingId);
		},
	};
}
