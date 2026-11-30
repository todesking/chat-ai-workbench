import { useState } from "react";
import type { Message, SubmitKey } from "../../lib/api-types.ts";
import type { AsideGroup } from "../../lib/conversation-tree.ts";
import type { LiveGeneration } from "../../lib/generation-events.ts";
import { messageText } from "../../lib/message-text.ts";
import { messageActions } from "./message-actions.ts";
import { MessageEditor } from "./message-editor.tsx";
import { MessageView } from "./message-view.tsx";
import { RegenerateDialog } from "./regenerate-dialog.tsx";
import type { Thread } from "./use-conversation-chat.ts";

// The messages of one thread (the main thread or the aside pane) with their
// menus, editors and "n asides" lists.
export function ThreadMessages({
	conversationId,
	thread,
	submitKey,
	liveOf,
	parentOf,
	asideGroupsOf,
	onShowAside,
	onShowDetails,
}: {
	conversationId: string;
	thread: Thread;
	submitKey: SubmitKey;
	liveOf: (message: Message) => LiveGeneration | undefined;
	parentOf: (message: Message) => Message | undefined;
	asideGroupsOf: (replyId: string) => readonly AsideGroup[];
	onShowAside: (messageId: string) => void;
	onShowDetails: (generationId: string) => void;
}) {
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
							regenerateWithSettings: setRegenerating,
							showDetails: onShowDetails,
						})}
						editor={
							editingId === message.id ? (
								<MessageEditor
									initialText={messageText(message.content)}
									submitKey={submitKey}
									onSubmit={(text) => thread.submitEdit(message, text)}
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
					conversationId={conversationId}
					target={regenerating}
					onSubmit={(generate) =>
						thread.regenerateWithSettings(regenerating, generate)
					}
					onClose={() => setRegenerating(null)}
				/>
			)}
		</>
	);
}
