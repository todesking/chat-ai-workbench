import type { InferRequestType, InferResponseType } from "hono/client";
import type { client } from "./api.ts";

type ConversationsApi = typeof client.api.conversations;
type ConversationApi = ConversationsApi[":id"];

export type ConversationPage = InferResponseType<ConversationsApi["$get"], 200>;
export type ConversationSummary = ConversationPage["items"][number];
export type ConversationDetail = InferResponseType<
	ConversationApi["$get"],
	200
>;
export type Message = ConversationDetail["messages"][number];
export type MessageContent = Message["content"];
export type ContentPart = MessageContent[number];
export type MessageGeneration = NonNullable<Message["generation"]>;
export type GenerationUsage = NonNullable<MessageGeneration["usage"]>;
export type GenerationError = NonNullable<MessageGeneration["error"]>;
export type PostMessagesBody = InferRequestType<
	ConversationApi["messages"]["$post"]
>["json"];
export type PostMessagesResult = InferResponseType<
	ConversationApi["messages"]["$post"],
	201
>;
export type AppSettings = InferResponseType<
	typeof client.api.config.app.$get,
	200
>;
export type SubmitKey = AppSettings["ui"]["submitKey"];
