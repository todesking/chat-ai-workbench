import * as z from "zod";

export const MessageRoleSchema = z.enum(["user", "assistant"]);
export type MessageRole = z.infer<typeof MessageRoleSchema>;

// Marks the root of an aside: a user message asking about a quoted part of
// its parent assistant message, kept off the main thread.
export const MESSAGE_ASIDE_QUOTE_MAX_LENGTH = 10000;
export const MessageAsideSchema = z.strictObject({
	quote: z.string().min(1).max(MESSAGE_ASIDE_QUOTE_MAX_LENGTH),
});
export type MessageAside = z.infer<typeof MessageAsideSchema>;

export const ConversationListStateSchema = z.enum(["active", "deleted", "all"]);
export type ConversationListState = z.infer<typeof ConversationListStateSchema>;
