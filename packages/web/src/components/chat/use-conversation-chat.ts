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
	PostMessagesResult,
} from "../../lib/api-types.ts";
import {
	abortGeneration,
	addPostedMessages,
	asideRootBody,
	editMessageBody,
	type GenerateRequest,
	leafAfterPost,
	postMessages,
	regenerateBody,
	sameSettingsRegenerateBody,
	setActiveLeaf,
	userMessageBody,
} from "../../lib/chat-api.ts";
import { withAside, withoutFocus } from "../../lib/conversation-search.ts";
import { hasStreamingReply } from "../../lib/conversation-status.ts";
import {
	type AsideGroup,
	asideBranch,
	asideGroups,
	childrenByParent,
	isInAside,
	leafAfterSwitch,
	siblingsOf,
	visiblePath,
} from "../../lib/conversation-tree.ts";
import type { LiveGeneration } from "../../lib/generation-events.ts";
import {
	conversationQuery,
	effectiveSettingsQuery,
	queryKeys,
} from "../../lib/queries.ts";
import { generateRequest } from "../../lib/settings-form.ts";
import type { SiblingNavigation } from "./message-view.tsx";
import { useGenerationStreams } from "./use-generation-streams.ts";
import { useMarkSeen } from "./use-mark-seen.ts";

export const TITLE_POLL_INTERVAL_MS = 2000;
export const TITLE_POLL_TIMEOUT_MS = 30_000;

const NO_MESSAGES: readonly Message[] = [];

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

function streamingGenerations(path: readonly Message[]): string[] {
	return path.flatMap((message) =>
		message.role === "assistant" &&
		message.status === "streaming" &&
		message.generationId !== null
			? [message.generationId]
			: [],
	);
}

type ThreadOptions = {
	conversationId: string;
	messages: readonly Message[];
	children: Map<string | null, Message[]>;
	path: Message[];
	live: Readonly<Record<string, LiveGeneration>>;
	// Where the next message goes (and whose effective settings it starts
	// from); null for a new root.
	position: string | null;
	// Whether the thread is shown (and its settings needed).
	enabled: boolean;
	sendBody: (text: string, generate: GenerateRequest) => PostMessagesBody;
	onPosted: (result: PostMessagesResult) => void | Promise<void>;
	onSwitch: (leafId: string) => void;
	onRefresh: () => void;
	// Posts run in this mutation scope, one at a time with branch switches.
	scope: { id: string };
	// Whether a branch switch is queued, so that a post must not move the
	// cached active leaf.
	switchPending: () => boolean;
	onPostSettled: () => void;
};

// One displayed branch (the main thread or the aside pane) and the
// operations on it. The conversation query and the generation streams are
// shared by the threads.
function useThread({
	conversationId,
	messages,
	children,
	path,
	live,
	position,
	enabled,
	sendBody,
	onPosted,
	onSwitch,
	onRefresh,
	scope,
	switchPending,
	onPostSettled,
}: ThreadOptions) {
	const queryClient = useQueryClient();
	// Unsent changes to the generation settings, kept as a merge patch so
	// that they follow branch switches.
	const [settingsPatch, setSettingsPatch] = useState<JsonObject>({});
	const [editingId, setEditingId] = useState<string | null>(null);

	const leaf = path.at(-1);
	const effective = useQuery({
		...effectiveSettingsQuery(conversationId, position),
		enabled,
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

	// A function body is resolved first, so that failing to build the request
	// is shown like a failed post.
	const post = useMutation({
		scope,
		mutationFn: async (
			body: PostMessagesBody | (() => Promise<PostMessagesBody>),
		) =>
			postMessages(
				conversationId,
				typeof body === "function" ? await body() : body,
			),
		onSuccess: async (result) => {
			addPostedMessages(queryClient, conversationId, result, {
				keepActiveLeaf: switchPending(),
			});
			void queryClient.invalidateQueries({
				queryKey: queryKeys.conversationList,
			});
			setEditingId(null);
			await onPosted(result);
		},
		onSettled: onPostSettled,
	});

	const selectSibling = (siblings: readonly Message[], index: number) => {
		const target = siblings[index];
		if (target === undefined) return;
		const leafId = leafAfterSwitch(messages, target.id);
		if (leafId === undefined) return;
		setEditingId(null);
		onSwitch(leafId);
	};

	const stopMutation = useMutation({
		mutationFn: abortGeneration,
		onSettled: onRefresh,
	});

	return {
		path,
		leafLive,
		generatingId,
		posting: post.isPending,
		effective,
		settingsPatch,
		setSettingsPatch,
		editingId,
		setEditingId,
		siblingNavigation: (message: Message): SiblingNavigation => {
			const siblings = siblingsOf(children, message);
			const index = siblings.findIndex((s) => s.id === message.id);
			return {
				index,
				count: siblings.length,
				onSelect: (next: number) => selectSibling(siblings, next),
			};
		},
		send: async (text: string) => {
			await post.mutateAsync(sendBody(text, generateRequest(settingsPatch)));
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

export type Thread = ReturnType<typeof useThread>;

// A new aside not sent yet: the reply it asks about and the quote.
type AsideDraft = { sourceId: string; quote: string };

export type AsidePane = {
	kind: "draft" | "branch";
	// The reply the aside was opened from.
	sourceId: string;
	quote: string;
	// Changes whenever another aside or a new draft is opened in the pane.
	session: number;
	// The root of the shown aside; undefined for a draft.
	rootId: string | undefined;
	// Set when the aside was opened from inside another aside.
	outerId: string | undefined;
	thread: Thread;
};

// The state of a conversation page and the operations on it: the main
// thread, shown from the active leaf (or `messageId`, the `?m=` focus), and
// the aside pane, shown from `asideId` (`?aside=`) or a new aside's draft.
export function useConversationChat(
	conversationId: string,
	{ messageId, asideId }: { messageId?: string; asideId?: string } = {},
) {
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const [titleDeadline, setTitleDeadline] = useState<number | null>(null);
	const [draft, setDraft] = useState<AsideDraft | null>(null);
	const [session, setSession] = useState(0);

	const conversation = useQuery({
		...conversationQuery(conversationId),
		refetchInterval: (query) =>
			titleDeadline !== null &&
			query.state.data?.title === null &&
			Date.now() < titleDeadline
				? TITLE_POLL_INTERVAL_MS
				: false,
	});
	const messages = conversation.data?.messages ?? NO_MESSAGES;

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
	const children = useMemo(() => childrenByParent(messages), [messages]);
	const byId = useMemo(
		() => new Map(messages.map((m) => [m.id, m])),
		[messages],
	);
	const branch = useMemo(
		() =>
			draft !== null || asideId === undefined
				? undefined
				: asideBranch(messages, asideId),
		[messages, asideId, draft],
	);
	const asidePath = branch?.path ?? [];
	const groupsOf = useMemo(() => {
		const cache = new Map<string, AsideGroup[]>();
		return (replyId: string) => {
			const cached = cache.get(replyId);
			if (cached !== undefined) return cached;
			const groups = asideGroups(messages, replyId);
			cache.set(replyId, groups);
			return groups;
		};
	}, [messages]);

	const refresh = () => {
		void queryClient.invalidateQueries({
			queryKey: queryKeys.conversation(conversationId),
		});
		void queryClient.invalidateQueries({
			queryKey: queryKeys.conversationList,
		});
	};

	const mainStreaming = streamingGenerations(path);
	const live = useGenerationStreams(
		[...mainStreaming, ...streamingGenerations(asidePath)],
		refresh,
	);

	// A reply on the main thread of an untitled conversation starts a title
	// generation, so poll once a reply seen streaming on it is complete. This
	// is checked in the fetched data, not at the stream's end, since a refetch
	// that shows the reply done first drops the stream. Replies already done
	// when the page opened start nothing.
	const seenStreaming = useRef(new Set<string>());
	useEffect(() => {
		if (conversation.data === undefined) return;
		const seen = seenStreaming.current;
		let completed = false;
		for (const message of conversation.data.messages) {
			if (
				message.generationId === null ||
				message.status === "streaming" ||
				!seen.delete(message.generationId)
			) {
				continue;
			}
			if (message.status === "complete") completed = true;
		}
		for (const id of streamingGenerations(path)) seen.add(id);
		if (completed && conversation.data.title === null) {
			setTitleDeadline(Date.now() + TITLE_POLL_TIMEOUT_MS);
		}
	}, [conversation.data, path]);

	useListRefreshOnTitle(queryClient, conversation.data?.title ?? null);
	useMarkSeen(conversationId, hasStreamingReply(messages));

	const setSearch = (
		update: (search: Record<string, unknown>) => Record<string, unknown>,
		replace: boolean,
	) =>
		navigate({
			to: "/c/$conversationId",
			params: { conversationId },
			search: (prev) => update(prev),
			replace,
		});
	const showAside = (leafId: string | undefined, replace = false) =>
		setSearch((search) => withAside(search, leafId), replace);

	// `?m=` overrides the active leaf, so drop it once the active leaf moves.
	const clearFocus = () => {
		if (messageId === undefined) return;
		void setSearch(withoutFocus, true);
	};

	// Branch switches and posts (of both threads) run one at a time in the
	// order they were made, so that a PATCH of the active leaf cannot reach
	// the server after a post made later and move the leaf back.
	const scope = { id: `conversation:${conversationId}` };
	const switchKey = ["switch-branch", conversationId];
	const switchPending = () =>
		queryClient.isMutating({ mutationKey: switchKey }) > 0;
	const switched = useRef(false);
	// Refetch once the last queued switch or post settles after a switch, so
	// that a refetch which raced with the PATCH cannot leave a stale active
	// leaf behind, and none started before a queued post drops its messages.
	const settleScope = () => {
		const pending = queryClient.isMutating({
			predicate: (mutation) => mutation.options.scope?.id === scope.id,
		});
		if (pending > 1 || !switched.current) return;
		switched.current = false;
		void queryClient.invalidateQueries({
			queryKey: queryKeys.conversation(conversationId),
		});
	};
	const switchBranch = useMutation({
		mutationKey: switchKey,
		scope,
		mutationFn: (leafId: string) => setActiveLeaf(conversationId, leafId),
		onMutate: async (leafId) => {
			switched.current = true;
			const key = queryKeys.conversation(conversationId);
			await queryClient.cancelQueries({ queryKey: key });
			queryClient.setQueryData<ConversationDetail>(key, (old) =>
				old === undefined ? old : { ...old, activeLeafId: leafId },
			);
			clearFocus();
		},
		onSettled: settleScope,
	});

	const leaf = path.at(-1);
	const main = useThread({
		conversationId,
		messages,
		children,
		path,
		live,
		position: leaf?.id ?? null,
		enabled: conversation.data !== undefined,
		sendBody: (text, generate) =>
			userMessageBody(leaf?.id ?? null, text, generate),
		onPosted: () => clearFocus(),
		onSwitch: (leafId) => switchBranch.mutate(leafId),
		onRefresh: refresh,
		scope,
		switchPending,
		onPostSettled: settleScope,
	});

	const asideLeaf = asidePath.at(-1);
	const asidePosition = draft?.sourceId ?? asideLeaf?.id;
	const aside = useThread({
		conversationId,
		messages,
		children,
		path: asidePath,
		live,
		position: asidePosition ?? null,
		enabled: conversation.data !== undefined && asidePosition !== undefined,
		sendBody: (text, generate) =>
			draft !== null
				? asideRootBody(draft.sourceId, draft.quote, text, generate)
				: userMessageBody(asideLeaf?.id ?? null, text, generate),
		// The pane follows the new branch; the main thread stays as it is,
		// since the active leaf does not move inside asides.
		onPosted: async (result) => {
			const newLeaf = leafAfterPost(result);
			if (newLeaf !== undefined) await showAside(newLeaf, true);
			setDraft(null);
		},
		onSwitch: (leafId) => void showAside(leafId, true),
		onRefresh: refresh,
		scope,
		switchPending,
		onPostSettled: settleScope,
	});

	const reset = () => {
		setSession((n) => n + 1);
		aside.setSettingsPatch({});
		aside.setEditingId(null);
	};

	const source =
		draft ??
		(branch === undefined || branch.root.parentId === null
			? undefined
			: {
					sourceId: branch.root.parentId,
					quote: branch.root.aside?.quote ?? "",
				});
	const pane: AsidePane | null =
		source === undefined
			? null
			: {
					kind: draft === null ? "branch" : "draft",
					...source,
					session,
					rootId: draft === null ? branch?.root.id : undefined,
					outerId: isInAside(byId, source.sourceId)
						? source.sourceId
						: undefined,
					thread: aside,
				};

	return {
		conversation,
		main,
		pane,
		liveOf: (message: Message) =>
			message.generationId === null ? undefined : live[message.generationId],
		parentOf: (message: Message) =>
			message.parentId === null ? undefined : byId.get(message.parentId),
		asideGroupsOf: groupsOf,
		// Opens a new aside about `quote` in the reply `sourceId` as a draft;
		// the aside is created when its first message is sent.
		openAside: (sourceId: string, quote: string) => {
			reset();
			setDraft({ sourceId, quote });
			if (asideId !== undefined) void showAside(undefined, true);
		},
		// Shows the branch of an aside through `messageId` in the pane.
		showAside: (messageId: string) => {
			reset();
			setDraft(null);
			void showAside(messageId);
		},
		closeAside: () => {
			reset();
			setDraft(null);
			if (asideId !== undefined) void showAside(undefined);
		},
	};
}
