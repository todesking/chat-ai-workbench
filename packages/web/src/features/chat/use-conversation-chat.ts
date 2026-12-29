import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useMemo } from "react";
import { invalidateChanged } from "../../api/changed-queries.ts";
import { conversationQuery } from "../../api/queries.ts";
import type { Message } from "../../api/types.ts";
import { toAnotherPage } from "../../components/common/unsaved-changes.tsx";
import { useMounted } from "../../lib/use-mounted.ts";
import { useAside } from "./aside/use-aside.ts";
import { userMessageBody } from "./chat-api.ts";
import { conversationDraftKey } from "./composer/composer-draft.ts";
import { withoutFocus } from "./conversation-search.ts";
import { hasStreamingReply, runningGeneration } from "./conversation-status.ts";
import {
	type AsideGroup,
	asideBranch,
	asideGroupsByReply,
	childrenByParent,
	visiblePath,
} from "./conversation-tree.ts";
import { useBranchSwitch } from "./use-branch-switch.ts";
import { useGenerationStreams } from "./use-generation-streams.ts";
import { useMarkSeen } from "./use-mark-seen.ts";
import { type ThreadConversation, useThread } from "./use-thread.ts";

const NO_MESSAGES: readonly Message[] = [];
const NO_ASIDES: readonly AsideGroup[] = [];

function streamingGenerations(path: readonly Message[]): string[] {
	return path.flatMap((message) => runningGeneration(message)?.id ?? []);
}

// The state of a conversation page and the operations on it: the main
// thread, shown from the active leaf (or `messageId`, the `?m=` focus), and
// the aside pane, shown from `asideId` (`?aside=`).
export function useConversationChat(
	conversationId: string,
	{ messageId, asideId }: { messageId?: string; asideId?: string } = {},
) {
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const mounted = useMounted();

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
	// `MessageView` depends on getting the same array until the messages change.
	const asides = useMemo(() => asideGroupsByReply(messages), [messages]);

	const shownAside = useMemo(
		() => (asideId === undefined ? undefined : asideBranch(messages, asideId)),
		[messages, asideId],
	);

	const refresh = () => {
		void invalidateChanged(queryClient, {
			type: "conversation",
			id: conversationId,
			detail: true,
		});
	};

	const live = useGenerationStreams(
		[
			...streamingGenerations(path),
			...streamingGenerations(shownAside?.path ?? []),
		],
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
	// them back. Does not ask about unsaved changes: what loses any has done so
	// before, and nothing may stop the URL from following what was sent.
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
			ignoreBlocker: true,
		});
	};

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
		draftKey: conversationDraftKey(conversationId),
		position: leaf?.id ?? null,
		enabled: conversation.data !== undefined,
		editTarget: "the edited message",
		isEditLostBy: toAnotherPage,
		sendBody: (input, generate) =>
			userMessageBody(leaf?.id ?? null, input, generate),
		onPosted: () => clearFocus(),
		onSwitch: switchTo,
		onRefresh: refresh,
	});

	const { pane, newAside, openAside, showAside, closeAside } = useAside({
		asideId,
		branch: shownAside,
		conversation: shared,
		queue,
		byId,
		loaded: conversation.data !== undefined,
		setSearch,
		onRefresh: refresh,
	});

	return {
		conversation,
		children,
		main,
		pane,
		newAside,
		liveOf: (message: Message) =>
			message.generation === null ? undefined : live[message.generation.id],
		parentOf: (message: Message) =>
			message.parentId === null ? undefined : byId.get(message.parentId),
		asideGroupsOf: (replyId: string) => asides.get(replyId) ?? NO_ASIDES,
		openAside,
		showAside,
		closeAside,
	};
}
