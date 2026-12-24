import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import type { Message } from "../../lib/api-types.ts";
import { invalidateChanged } from "../../lib/changed-queries.ts";
import {
	asideRootBody,
	leafAfterPost,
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
	asideGroupsByReply,
	childrenByParent,
	isInAside,
	visiblePath,
} from "../../lib/conversation-tree.ts";
import { conversationQuery } from "../../lib/queries.ts";
import { useMounted } from "../../lib/use-mounted.ts";
import { useBranchSwitch } from "./use-branch-switch.ts";
import { useGenerationStreams } from "./use-generation-streams.ts";
import { useMarkSeen } from "./use-mark-seen.ts";
import {
	type Thread,
	type ThreadConversation,
	useThread,
} from "./use-thread.ts";

const NO_MESSAGES: readonly Message[] = [];
const NO_ASIDES: readonly AsideGroup[] = [];

function streamingGenerations(path: readonly Message[]): string[] {
	return path.flatMap((message) => runningGeneration(message)?.id ?? []);
}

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
	const mounted = useMounted();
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
	// `MessageView` depends on getting the same array until the messages change.
	const asides = useMemo(() => asideGroupsByReply(messages), [messages]);

	const refresh = () => {
		void invalidateChanged(queryClient, {
			type: "conversation",
			id: conversationId,
			detail: true,
		});
	};

	const live = useGenerationStreams(
		[...streamingGenerations(path), ...streamingGenerations(asidePath)],
		refresh,
	);
	const shared: ThreadConversation = {
		id: conversationId,
		messages,
		children,
		live,
	};

	useMarkSeen(conversationId, {
		streaming: hasStreamingReply(messages),
		unseen: conversation.data && conversation.data.unseenResult !== null,
	});

	// Does nothing once the user has left the conversation, as it would bring
	// them back.
	const setSearch = async (
		update: (search: Record<string, unknown>) => Record<string, unknown>,
		replace: boolean,
	) => {
		if (!mounted.current) return;
		await navigate({
			to: "/c/$conversationId",
			params: { conversationId },
			search: (prev) => update(prev),
			replace,
		});
	};
	const showAside = (leafId: string | undefined, replace = false) =>
		setSearch((search) => withAside(search, leafId), replace);

	// `?m=` overrides the active leaf, so drop it once the active leaf moves.
	const clearFocus = () => {
		if (messageId === undefined) return;
		void setSearch(withoutFocus, true);
	};

	const { switchTo, queue } = useBranchSwitch(conversationId, {
		onSwitch: clearFocus,
	});

	const leaf = path.at(-1);
	const main = useThread({
		conversation: shared,
		queue,
		path,
		target: "main",
		position: leaf?.id ?? null,
		enabled: conversation.data !== undefined,
		sendBody: (input, generate) =>
			userMessageBody(leaf?.id ?? null, input, generate),
		onPosted: () => clearFocus(),
		onSwitch: switchTo,
		onRefresh: refresh,
	});

	const asideLeaf = asidePath.at(-1);
	const asidePosition = draft?.sourceId ?? asideLeaf?.id;
	const asideTarget =
		draft !== null
			? `${session}:draft`
			: branch === undefined
				? null
				: `${session}:${branch.root.id}`;
	const aside = useThread({
		conversation: shared,
		queue,
		path: asidePath,
		target: asideTarget,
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
			// Not a draft opened meanwhile.
			setDraft((current) => (current === draft ? null : current));
		},
		onSwitch: (leafId) => void showAside(leafId, true),
		onRefresh: refresh,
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
		asideGroupsOf: (replyId: string) => asides.get(replyId) ?? NO_ASIDES,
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
