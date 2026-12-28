import { type RefObject, useMemo, useRef, useState } from "react";
import type { Message } from "../../../api/types.ts";
import {
	type Navigation,
	toAnotherPage,
	type UnsavedChanges,
	useConfirmDiscard,
} from "../../../components/common/unsaved-changes.tsx";
import { asideRootBody, leafAfterPost, userMessageBody } from "../chat-api.ts";
import {
	validateConversationSearch,
	withAside,
} from "../conversation-search.ts";
import { asideBranch, isInAside } from "../conversation-tree.ts";
import type { ConversationQueue } from "../use-branch-switch.ts";
import {
	type Thread,
	type ThreadConversation,
	useThread,
} from "../use-thread.ts";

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
	// For the component that has the input of a draft.
	draftChanges: RefObject<UnsavedChanges | null>;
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

	const draftChanges = useRef<UnsavedChanges | null>(null);
	const confirmDiscard = useConfirmDiscard();

	// An edit is kept while the pane shows another aside, and shown again with
	// its message.
	const isEditLostBy = (navigation: Navigation) => {
		if (toAnotherPage(navigation)) return true;
		const { aside } = validateConversationSearch(navigation.next.search);
		return (
			aside === undefined ||
			asideBranch(conversation.messages, aside) === undefined
		);
	};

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
		editTarget: "the edited message in the aside",
		isEditLostBy,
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

	const confirmReset = () =>
		confirmDiscard([thread.editLoss.changes.current, draftChanges.current]);
	// To be called together with the change of what is shown: the input starts
	// over from what the pane shows then.
	const reset = () => {
		nextSession();
		thread.setSettingsPatch({});
		thread.stopEdit();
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
					draftChanges,
				};

	return {
		pane,
		// Opens a new aside about `quote` in the reply `sourceId` as a draft;
		// the aside is created when its first message is sent.
		openAside: async (sourceId: string, quote: string) => {
			if (!(await confirmReset())) return;
			reset();
			setDraft({ sourceId, quote });
			if (asideId !== undefined) void showLeaf(undefined, true);
		},
		// Shows the branch of an aside through `messageId` in the pane.
		showAside: async (messageId: string) => {
			if (!(await confirmReset())) return;
			reset();
			setDraft(null);
			void showLeaf(messageId);
		},
		closeAside: async () => {
			if (!(await confirmReset())) return;
			reset();
			setDraft(null);
			if (asideId !== undefined) void showLeaf(undefined);
		},
	};
}
