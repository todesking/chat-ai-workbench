import * as z from "zod";

// Tells that something changed, not its new value: clients fetch the data
// again.
export const AppEventSchema = z.discriminatedUnion("type", [
	z.object({
		type: z.literal("conversation"),
		id: z.string(),
		// Whether the conversation's content (title, active leaf, default
		// settings, messages, reply status) may have changed too, not only what
		// the conversation list shows.
		detail: z.boolean(),
	}),
	// A generation started or ended.
	z.object({
		type: z.literal("generation"),
		id: z.string(),
		conversationId: z.string(),
	}),
	// A project or its documents were created, changed or deleted.
	z.object({ type: z.literal("project"), projectId: z.string() }),
	// config.json (including its load error) or the secrets changed.
	z.object({ type: z.literal("config") }),
	// The ChatGPT sign-in of a provider changed.
	z.object({ type: z.literal("chatgpt"), provider: z.string() }),
]);
export type AppEvent = z.infer<typeof AppEventSchema>;

export type AppEventType = AppEvent["type"];

export const APP_EVENT_TYPES: readonly AppEventType[] =
	AppEventSchema.options.map((option) => option.shape.type.value);
