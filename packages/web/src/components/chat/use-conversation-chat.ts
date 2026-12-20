import type { JsonObject } from "@caw/core/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useMemo, useRef, useState } from "react";
import type {
	ConversationDetail,
	Message,
	PostMessagesBody,
	PostMessagesResult,
} from "../../lib/api-types.ts";
import {
	conversationScope,
	queuedConversationChanges,
} from "../../lib/app-event-refresh.ts";
import {
	abortGeneration,
	addPostedMessages,
	asideRootBody,
	editMessageBody,
	type GenerateRequest,
	leafAfterPost,
	type MessageInput,
	postMessages,
	type RegenerateTarget,
	regenerateBody,
	setActiveLeaf,
	userMessageBody,
} from "../../lib/chat-api.ts";
import { withAside, withoutFocus } from "../../lib/conversation-search.ts";
import {
	hasStreamingReply,
	runningGeneration,
} from "../../lib/conversation-status.ts";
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

const NO_MESSAGES: readonly Message[] = [];

function streamingGenerations(path: readonly Message[]): string[] {
	return path.flatMap((message) => runningGeneration(message)?.id ?? []);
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
	sendBody: (
		input: MessageInput,
		generate: GenerateRequest,
	) => PostMessagesBody;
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
		leaf?.generation == null ? undefined : live[leaf.generation.id];
	// The stream may tell that the reply is done before the refetch does.
	const generatingId =
		leaf !== undefined &&
		(leafLive === undefined || leafLive.status === "running")
			? (runningGeneration(leaf)?.id ?? null)
			: null;

	const post = useMutation({
		scope,
		mutationFn: (body: PostMessagesBody) => postMessages(conversationId, body),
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
		send: async (input: MessageInput) => {
			await post.mutateAsync(sendBody(input, generateRequest(settingsPatch)));
			setSettingsPatch({});
		},
		submitEdit: (message: Message, input: MessageInput) =>
			post.mutateAsync(editMessageBody(message, input)),
		regenerate: (target: RegenerateTarget) =>
			post.mutate(regenerateBody(target)),
		regenerateWithChanges: (target: RegenerateTarget, patch: JsonObject) =>
			post.mutateAsync(regenerateBody(target, patch)),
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
	const [draft, setDraft] = useState<AsideDraft | null>(null);
	const [session, setSession] = useState(0);

	const conversation = useQuery(conversationQuery(conversationId));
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

	const live = useGenerationStreams(
		[...streamingGenerations(path), ...streamingGenerations(asidePath)],
		refresh,
	);

	useMarkSeen(conversationId, {
		streaming: hasStreamingReply(messages),
		unseen: conversation.data && conversation.data.unseenResult !== null,
	});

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
	const scope = conversationScope(conversationId);
	const switchKey = ["switch-branch", conversationId];
	const switchPending = () =>
		queryClient.isMutating({ mutationKey: switchKey }) > 0;
	const switched = useRef(false);
	// Refetch once the last queued switch or post settles after a switch, so
	// that a refetch which raced with the PATCH cannot leave a stale active
	// leaf behind, and none started before a queued post drops its messages.
	const settleScope = () => {
		// The settling one is still counted.
		const pending = queuedConversationChanges(queryClient, conversationId);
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
		sendBody: (input, generate) =>
			userMessageBody(leaf?.id ?? null, input, generate),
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
		sendBody: (input, generate) =>
			draft !== null
				? asideRootBody(draft.sourceId, draft.quote, input, generate)
				: userMessageBody(asideLeaf?.id ?? null, input, generate),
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
			message.generation === null ? undefined : live[message.generation.id],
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
