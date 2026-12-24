import { useState } from "react";
import type { Message, SubmitKey } from "../../lib/api-types.ts";
import type { AsideGroup } from "../../lib/conversation-tree.ts";
import type { LiveGeneration } from "../../lib/generation-events.ts";
import { messageFiles, messageText } from "../../lib/message-text.ts";
import { messageActions } from "./message-actions.ts";
import { MessageEditor } from "./message-editor.tsx";
import { MessageView } from "./message-view.tsx";
import { RegenerateDialog } from "./regenerate-dialog.tsx";
import type { Thread } from "./use-conversation-chat.ts";

// What the page gives to both of its threads: the main one and the aside's.
export type ThreadContext = {
	submitKey: SubmitKey;
	liveOf: (message: Message) => LiveGeneration | undefined;
	parentOf: (message: Message) => Message | undefined;
	asideGroupsOf: (replyId: string) => readonly AsideGroup[];
	onShowAside: (messageId: string) => void;
	onShowDetails: (generationId: string) => void;
};

// The messages of one thread (the main thread or the aside pane) with their
// menus, editors and "n asides" lists.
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
	const [regenerating, setRegenerating] = useState<{
		parentId: string;
		generationId: string;
	} | null>(null);
	const { generatingId, editingId } = thread;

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
						siblings={thread.siblingNavigation(message)}
						asides={
							groups.length === 0 ? undefined : { groups, onOpen: onShowAside }
						}
						actions={messageActions(message, {
							live: liveOf(message),
							parent: parentOf(message),
							busy: generatingId !== null || thread.posting,
							edit: (target) => thread.setEditingId(target.id),
							regenerate: thread.regenerate,
							regenerateWithChanges: setRegenerating,
							showDetails: onShowDetails,
						})}
						editor={
							editingId === message.id ? (
								<MessageEditor
									initialText={messageText(message.content)}
									initialFiles={messageFiles(message.content)}
									submitKey={submitKey}
									onSubmit={(input) => thread.submitEdit(message, input)}
									onCancel={() => thread.setEditingId(null)}
									disabled={generatingId !== null}
								/>
							) : undefined
						}
					/>
				);
			})}
			{regenerating !== null && (
				<RegenerateDialog
					target={regenerating}
					onSubmit={(patch) =>
						thread.regenerateWithChanges(regenerating, patch)
					}
					onClose={() => setRegenerating(null)}
				/>
			)}
		</>
	);
}
