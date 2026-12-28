import type { ComponentProps } from "react";
import type { Message, SubmitKey } from "../../api/types.ts";
import type { AsideGroup } from "./conversation-tree.ts";
import type { LiveGeneration } from "./generation-events.ts";
import { messageActions } from "./message-actions.ts";
import { MessageEditor } from "./message-editor.tsx";
import { MessageView } from "./message-view.tsx";
import { useEditInput, useRegenerateDialog } from "./thread-inputs.tsx";
import type { Thread } from "./use-thread.ts";

// What the page gives to both of its threads: the main one and the aside's.
export type ThreadContext = {
	submitKey: SubmitKey;
	liveOf: (message: Message) => LiveGeneration | undefined;
	parentOf: (message: Message) => Message | undefined;
	asideGroupsOf: (replyId: string) => readonly AsideGroup[];
	onShowAside: (messageId: string) => void;
	onShowDetails: (generationId: string) => void;
};

// Apart from the messages so that typing does not render them again.
function ThreadMessageEditor(
	props: Omit<ComponentProps<typeof MessageEditor>, "input">,
) {
	return <MessageEditor {...props} input={useEditInput()} />;
}

// The messages of one thread (the main thread or the aside pane) with their
// menus, editors and "n asides" lists. Goes inside the `ThreadInputs` of the
// thread.
export function ThreadMessages({
	thread,
	context,
}: {
	thread: Thread;
	context: ThreadContext;
}) {
	const {
		submitKey,
		liveOf,
		parentOf,
		asideGroupsOf,
		onShowAside,
		onShowDetails,
	} = context;
	const openRegenerate = useRegenerateDialog();
	const { generatingId, editing } = thread;

	return (
		<>
			{thread.path.map((message) => {
				const groups =
					message.role === "assistant" ? asideGroupsOf(message.id) : [];
				return (
					<MessageView
						key={message.id}
						message={message}
						live={liveOf(message)}
						onShowDetails={onShowDetails}
						siblings={thread.siblingNavigation(message)}
						asides={
							groups.length === 0 ? undefined : { groups, onOpen: onShowAside }
						}
						actions={messageActions(message, {
							live: liveOf(message),
							parent: parentOf(message),
							busy: generatingId !== null || thread.posting,
							edit: thread.startEdit,
							regenerate: thread.regenerate,
							regenerateWithChanges: openRegenerate,
							showDetails: onShowDetails,
						})}
						editor={
							editing?.message.id === message.id ? (
								<ThreadMessageEditor
									submitKey={submitKey}
									onSubmit={(input) => thread.submitEdit(message, input)}
									onCancel={thread.cancelEdit}
									disabled={generatingId !== null}
								/>
							) : undefined
						}
					/>
				);
			})}
		</>
	);
}
