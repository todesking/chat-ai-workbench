import { useMemo, useState } from "react";
import type { Message } from "../../lib/api-types.ts";
import {
	asideRootBody,
	leafAfterPost,
	userMessageBody,
} from "../../lib/chat-api.ts";
import { withAside } from "../../lib/conversation-search.ts";
import { asideBranch, isInAside } from "../../lib/conversation-tree.ts";
import type { ConversationQueue } from "./use-branch-switch.ts";
import {
	type Thread,
	type ThreadConversation,
	useThread,
} from "./use-thread.ts";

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

// What the aside pane shows: a new aside's draft, or else the branch through
// `asideId` (`?aside=`). Apart from `useAside`, which needs the streams of
// the replies on that branch.
export function useShownAside(
	messages: readonly Message[],
	asideId: string | undefined,
) {
	const [draft, setDraft] = useState<AsideDraft | null>(null);
	const [session, setSession] = useState(0);
	const branch = useMemo(
		() =>
			draft !== null || asideId === undefined
				? undefined
				: asideBranch(messages, asideId),
		[messages, asideId, draft],
	);
	return {
		asideId,
		draft,
		setDraft,
		session,
		nextSession: () => setSession((n) => n + 1),
		branch,
		path: branch?.path ?? [],
	};
}

type AsideOptions = {
	conversation: ThreadConversation;
	queue: ConversationQueue;
	byId: ReadonlyMap<string, Message>;
	// Whether the conversation is loaded.
	loaded: boolean;
	setSearch: (
		update: (search: Record<string, unknown>) => Record<string, unknown>,
		replace: boolean,
	) => Promise<void>;
	onRefresh: () => void;
};

// The aside pane (null when it is closed) and the operations that open and
// close it.
export function useAside(
	{
		asideId,
		draft,
		setDraft,
		session,
		nextSession,
		branch,
		path,
	}: ReturnType<typeof useShownAside>,
	{ conversation, queue, byId, loaded, setSearch, onRefresh }: AsideOptions,
) {
	const showLeaf = (leafId: string | undefined, replace = false) =>
		setSearch((search) => withAside(search, leafId), replace);

	const leaf = path.at(-1);
	const position = draft?.sourceId ?? leaf?.id;
	const target =
		draft !== null
			? `${session}:draft`
			: branch === undefined
				? null
				: `${session}:${branch.root.id}`;
	const thread = useThread({
		conversation,
		queue,
		path,
		target,
		position: position ?? null,
		enabled: loaded && position !== undefined,
		sendBody: (input, generate) =>
			draft !== null
				? asideRootBody(draft.sourceId, draft.quote, input, generate)
				: userMessageBody(leaf?.id ?? null, input, generate),
		// The pane follows the new branch; the main thread stays as it is,
		// since the active leaf does not move inside asides.
		onPosted: async (result) => {
			const newLeaf = leafAfterPost(result);
			if (newLeaf !== undefined) await showLeaf(newLeaf, true);
			// Not a draft opened meanwhile.
			setDraft((current) => (current === draft ? null : current));
		},
		onSwitch: (leafId) => void showLeaf(leafId, true),
		onRefresh,
	});

	const reset = () => {
		nextSession();
		thread.setSettingsPatch({});
		thread.setEditingId(null);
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
					thread,
				};

	return {
		pane,
		// Opens a new aside about `quote` in the reply `sourceId` as a draft;
		// the aside is created when its first message is sent.
		openAside: (sourceId: string, quote: string) => {
			reset();
			setDraft({ sourceId, quote });
			if (asideId !== undefined) void showLeaf(undefined, true);
		},
		// Shows the branch of an aside through `messageId` in the pane.
		showAside: (messageId: string) => {
			reset();
			setDraft(null);
			void showLeaf(messageId);
		},
		closeAside: () => {
			reset();
			setDraft(null);
			if (asideId !== undefined) void showLeaf(undefined);
		},
	};
}
