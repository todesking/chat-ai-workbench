import { type RefObject, useCallback, useRef, useState } from "react";
import type { Message } from "../../../api/types.ts";
import {
	type Navigation,
	toAnotherPage,
	type UnsavedChanges,
	useConfirmDiscard,
} from "../../../components/common/unsaved-changes.tsx";
import { leafAfterPost, userMessageBody } from "../chat-api.ts";
import { asideDraftKey } from "../composer/composer-draft.ts";
import { takeFocusWithoutKeyboard } from "../composer/take-focus.ts";
import {
	validateConversationSearch,
	withAside,
} from "../conversation-search.ts";
import {
	type AsideBranch,
	asideBranch,
	isInAside,
} from "../conversation-tree.ts";
import type { ConversationQueue } from "../use-branch-switch.ts";
import {
	type Thread,
	type ThreadConversation,
	useThread,
} from "../use-thread.ts";

const NO_MESSAGES: Message[] = [];

// What a new aside is about: the reply (`sourceId`) and the quote.
type AsideSource = { sourceId: string; quote: string };

// A new aside being written, for `AskDialog`.
export type NewAside = AsideSource & {
	conversationId: string;
	queue: ConversationQueue;
	onCreated: (leafId: string) => void;
	onClose: () => void;
};

export type AsidePane = {
	// The reply the aside was opened from.
	sourceId: string;
	quote: string;
	// Changes whenever an aside is opened in the pane.
	session: number;
	// Set when the aside was opened from inside another aside.
	outerId: string | undefined;
	thread: Thread;
	// For the component that has the unsent message: which navigations lose what
	// is not kept of it.
	inputLoss: {
		isLostBy: (navigation: Navigation) => boolean;
		changes: RefObject<UnsavedChanges | null>;
	};
	// Changes whenever the pane comes to show another aside, also through the
	// browser's history or a link, but not another version of the first question
	// that was switched to or sent in the pane.
	opened: number;
	// For the pane's composer when it is shown.
	focusCreated: (textarea: HTMLElement) => boolean;
};

type AsideOptions = {
	// `?aside=` and the branch through it, if there is one.
	asideId: string | undefined;
	branch: AsideBranch<Message> | undefined;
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

// The aside pane (null when it is closed), the new aside being written (null
// when there is none) and the operations that open and close them.
export function useAside({
	asideId,
	branch,
	conversation,
	queue,
	byId,
	loaded,
	setSearch,
	onRefresh,
}: AsideOptions) {
	const [session, setSession] = useState(0);
	const [asked, setAsked] = useState<AsideSource | null>(null);
	const showLeaf = (leafId: string | undefined, replace = false) =>
		setSearch((search) => withAside(search, leafId), replace);

	const rootId = branch?.root.id;
	const [shown, setShown] = useState({ rootId, opened: 0 });
	// The leaf that a switch or a post in the pane leads to.
	const [nextLeafId, setNextLeafId] = useState<string>();
	if (shown.rootId !== rootId) {
		const opened = asideId === nextLeafId ? shown.opened : shown.opened + 1;
		setShown({ rootId, opened });
		setNextLeafId(undefined);
	}
	const showNextLeaf = (leafId: string) => {
		setNextLeafId(leafId);
		return showLeaf(leafId, true);
	};

	const inputChanges = useRef<UnsavedChanges | null>(null);
	const confirmDiscard = useConfirmDiscard();

	// The root of the aside that the URL is about after a navigation.
	const nextRootId = ({ next }: Navigation) => {
		const { aside } = validateConversationSearch(next.search);
		return aside === undefined
			? undefined
			: asideBranch(conversation.messages, aside)?.root.id;
	};

	// An edit is kept while the pane shows another aside, and shown again with
	// its message.
	const isEditLostBy = (navigation: Navigation) =>
		toAnotherPage(navigation) || nextRootId(navigation) === undefined;

	const isInputLostBy = (navigation: Navigation) =>
		toAnotherPage(navigation) || nextRootId(navigation) !== rootId;

	// Set from the creation of an aside until its composer has the focus.
	const created = useRef(false);
	const focusCreated = useCallback((textarea: HTMLElement) => {
		if (!created.current || !takeFocusWithoutKeyboard(textarea)) return false;
		created.current = false;
		return true;
	}, []);

	const path = branch?.path ?? NO_MESSAGES;
	const leaf = path.at(-1);
	const thread = useThread({
		conversation,
		queue,
		path,
		target: branch === undefined ? null : `${session}:${branch.root.id}`,
		draftKey:
			branch === undefined
				? undefined
				: asideDraftKey(conversation.id, branch.root.id),
		position: leaf?.id ?? null,
		enabled: loaded && leaf !== undefined,
		editTarget: "the edited message in the aside",
		isEditLostBy,
		rootInput: inputChanges,
		sendBody: (input, generate) =>
			userMessageBody(leaf?.id ?? null, input, generate),
		// The pane follows the new branch; the main thread stays as it is,
		// since the active leaf does not move inside asides.
		onPosted: async (result) => {
			const newLeaf = leafAfterPost(result);
			if (newLeaf !== undefined) await showNextLeaf(newLeaf);
		},
		onSwitch: (leafId) => void showNextLeaf(leafId),
		onRefresh,
	});

	const confirmReset = () =>
		confirmDiscard([thread.editLoss.changes.current, inputChanges.current]);
	// To be called together with the change of what is shown: the input and the
	// settings start over from what the pane shows then.
	const reset = () => {
		setSession((n) => n + 1);
		created.current = false;
		setNextLeafId(undefined);
		thread.stopEdit();
	};

	const sourceId = branch?.root.parentId ?? null;
	const pane: AsidePane | null =
		branch === undefined || sourceId === null
			? null
			: {
					sourceId,
					quote: branch.root.aside?.quote ?? "",
					session,
					outerId: isInAside(byId, sourceId) ? sourceId : undefined,
					thread,
					inputLoss: {
						isLostBy: isInputLostBy,
						changes: inputChanges,
					},
					opened: shown.opened,
					focusCreated,
				};

	const newAside: NewAside | null = asked && {
		...asked,
		conversationId: conversation.id,
		queue,
		onCreated: (leafId) => {
			setAsked(null);
			reset();
			created.current = true;
			void showLeaf(leafId, true);
		},
		onClose: () => setAsked(null),
	};

	return {
		pane,
		newAside,
		// Starts a new aside about `quote` in the reply `sourceId`. The pane shows
		// it, in place of the one open, once it is created; what that loses is
		// asked about now, so that nothing stops the pane then.
		openAside: async (sourceId: string, quote: string) => {
			if (await confirmReset()) setAsked({ sourceId, quote });
		},
		// Shows the branch of an aside through `messageId` in the pane.
		showAside: async (messageId: string) => {
			if (!(await confirmReset())) return;
			reset();
			void showLeaf(messageId);
		},
		closeAside: async () => {
			if (!(await confirmReset())) return;
			reset();
			if (asideId !== undefined) void showLeaf(undefined);
		},
	};
}
