// What the conversation list shows next to a conversation's title.
export type ConversationMark = "generating" | "complete" | "error";

type StatusFields = {
	running: boolean;
	unseenResult: "complete" | "error" | null;
};

// A running reply wins over an unseen result. The open conversation never
// shows an unseen result: it is marked seen when a reply ends there, and a
// list fetched before that must not flash a mark.
export function conversationMark(
	conversation: StatusFields,
	open: boolean,
): ConversationMark | null {
	if (conversation.running) return "generating";
	if (open) return null;
	return conversation.unseenResult;
}

export function hasRunningConversation(
	pages: readonly { items: readonly { running: boolean }[] }[] | undefined,
): boolean {
	return (
		pages?.some((page) => page.items.some((item) => item.running)) ?? false
	);
}

// The generation writing the message at the moment; null for a message that is
// done, or was not generated.
export function runningGeneration<G extends { status: string }>(message: {
	generation: G | null;
}): G | null {
	return message.generation?.status === "running" ? message.generation : null;
}

// Whether a reply is being generated anywhere in the conversation (asides
// and branches not shown included).
export function hasStreamingReply(
	messages: readonly { generation: { status: string } | null }[],
): boolean {
	return messages.some((message) => runningGeneration(message) !== null);
}
