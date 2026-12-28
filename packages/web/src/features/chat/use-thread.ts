import type { JsonObject } from "@caw/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useRef, useState } from "react";
import { invalidateChanged } from "../../api/changed-queries.ts";
import { effectiveSettingsQuery } from "../../api/queries.ts";
import type {
	Message,
	PostMessagesBody,
	PostMessagesResult,
} from "../../api/types.ts";
import { useAppMutation } from "../../api/use-app-mutation.ts";
import {
	type Navigation,
	type UnsavedChanges,
	useConfirmDiscard,
} from "../../components/common/unsaved-changes.tsx";
import {
	abortGeneration,
	addPostedMessages,
	editMessageBody,
	type GenerateRequest,
	generateRequest,
	type MessageInput,
	postMessages,
	type RegenerateTarget,
	regenerateBody,
} from "./chat-api.ts";
import { runningGeneration } from "./conversation-status.ts";
import { leafAfterSwitch, siblingsOf } from "./conversation-tree.ts";
import type { LiveGeneration } from "./generation-events.ts";
import type { SiblingNavigation } from "./message-view.tsx";
import type { ConversationQueue } from "./use-branch-switch.ts";

export const REGENERATE_FAILURE_TITLE = "Could not regenerate the reply";

type Post = {
	body: PostMessagesBody;
	// The thread's `target` when the post was made. It is a variable of the
	// mutation, as TanStack Query replaces the callbacks of a running mutation
	// with those of the latest render.
	target: string | null;
	// Whether the body has the unsent settings changes.
	withSettings: boolean;
	// See `useAppMutation`.
	failureTitle: string | null;
};

// An edit of a message, a new object each time one is started.
export type MessageEdit = { readonly message: Message };

// What the threads of a conversation share.
export type ThreadConversation = {
	id: string;
	messages: readonly Message[];
	children: Map<string | null, Message[]>;
	live: Readonly<Record<string, LiveGeneration>>;
};

type ThreadOptions = {
	conversation: ThreadConversation;
	queue: ConversationQueue;
	path: Message[];
	// What the thread shows, null for nothing. A post answered when it is no
	// longer what it was made in leaves the thread alone.
	target: string | null;
	// Where the next message goes (and whose effective settings it starts
	// from); null for a new root.
	position: string | null;
	// Whether the thread is shown (and its settings needed).
	enabled: boolean;
	// What to call the edit of a message when asking before it is lost, and
	// whether a navigation loses it.
	editTarget: string;
	isEditLostBy: (navigation: Navigation) => boolean;
	sendBody: (
		input: MessageInput,
		generate: GenerateRequest,
	) => PostMessagesBody;
	onPosted: (result: PostMessagesResult) => void | Promise<void>;
	onSwitch: (leafId: string) => void;
	onRefresh: () => void;
};

// One displayed branch (the main thread or the aside pane) and the
// operations on it.
export function useThread({
	conversation: { id: conversationId, messages, children, live },
	queue,
	path,
	target,
	position,
	enabled,
	editTarget,
	isEditLostBy,
	sendBody,
	onPosted,
	onSwitch,
	onRefresh,
}: ThreadOptions) {
	const queryClient = useQueryClient();
	// Unsent changes to the generation settings, kept as a merge patch so
	// that they follow branch switches.
	const [settingsPatch, setSettingsPatch] = useState<JsonObject>({});
	const [editing, setEditing] = useState<MessageEdit | null>(null);
	const editChanges = useRef<UnsavedChanges | null>(null);
	const confirmDiscard = useConfirmDiscard();
	const shownTarget = useRef(target);
	useLayoutEffect(() => {
		shownTarget.current = target;
	}, [target]);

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

	const post = useAppMutation({
		scope: queue.scope,
		failureTitle: (post: Post) => post.failureTitle,
		mutationFn: ({ body }: Post) => postMessages(conversationId, body),
		onSuccess: async (result, post) => {
			addPostedMessages(queryClient, conversationId, result, {
				keepActiveLeaf: queue.switchPending(),
			});
			// Not the conversation itself: see `ConversationQueue`.
			void invalidateChanged(queryClient, {
				type: "conversation",
				id: conversationId,
				detail: false,
			});
			if (shownTarget.current !== post.target) return;
			await onPosted(result);
			if (post.withSettings) setSettingsPatch({});
		},
		onSettled: queue.onSettled,
	});

	const regeneration = (reply: RegenerateTarget, patch?: JsonObject) => ({
		body: regenerateBody(reply, patch),
		target,
		withSettings: false,
	});

	const stopEdit = () => setEditing(null);
	const confirmDiscardEdit = () => confirmDiscard([editChanges.current]);

	// Switches from a message of the path to a sibling of it, which hides the
	// messages from there on.
	const switchVersion = async (from: Message, to: Message) => {
		const leafId = leafAfterSwitch(messages, to.id);
		if (leafId === undefined) return;
		const hidden = path.slice(path.findIndex((m) => m.id === from.id));
		if (hidden.some((m) => m.id === editing?.message.id)) {
			if (!(await confirmDiscardEdit())) return;
			stopEdit();
		}
		onSwitch(leafId);
	};

	const stopMutation = useAppMutation({
		failureTitle: () => "Could not stop the generation",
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
		editing,
		// For the component that has the input of the edit.
		editLoss: {
			target: editTarget,
			isLostBy: isEditLostBy,
			changes: editChanges,
		},
		startEdit: async (message: Message) => {
			if (await confirmDiscardEdit()) setEditing({ message });
		},
		cancelEdit: async () => {
			if (await confirmDiscardEdit()) stopEdit();
		},
		// Without asking.
		stopEdit,
		siblingNavigation: (message: Message): SiblingNavigation => {
			const siblings = siblingsOf(children, message);
			const index = siblings.findIndex((s) => s.id === message.id);
			return {
				index,
				count: siblings.length,
				onSelect: (next: number) => {
					const sibling = siblings[next];
					if (sibling !== undefined) void switchVersion(message, sibling);
				},
			};
		},
		send: (input: MessageInput) =>
			post.mutateAsync({
				body: sendBody(input, generateRequest(settingsPatch)),
				target,
				withSettings: true,
				failureTitle: "Could not send the message",
			}),
		submitEdit: async (message: Message, input: MessageInput) => {
			await post.mutateAsync({
				body: editMessageBody(message, input),
				target,
				withSettings: false,
				failureTitle: "Could not send the edited message",
			});
			// Also when the thread shows something else by now, as the input is
			// emptied. Nothing else that is sent closes the editor.
			setEditing((current) => (current === editing ? null : current));
		},
		regenerate: (reply: RegenerateTarget) =>
			post.mutate({
				...regeneration(reply),
				failureTitle: REGENERATE_FAILURE_TITLE,
			}),
		regenerateWithChanges: (reply: RegenerateTarget, patch: JsonObject) =>
			// The dialog tells of a failure.
			post.mutateAsync({ ...regeneration(reply, patch), failureTitle: null }),
		stopping: stopMutation.isPending,
		stop: () => {
			if (generatingId !== null) stopMutation.mutate(generatingId);
		},
	};
}

export type Thread = ReturnType<typeof useThread>;
