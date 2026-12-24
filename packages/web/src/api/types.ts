import type { InferRequestType, InferResponseType } from "hono/client";
import type { client } from "./client.ts";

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
export type EffectiveSettings = InferResponseType<
	ConversationApi["effective-settings"]["$get"],
	200
>;
type GenerationsApi = typeof client.api.generations;
type GenerationApi = GenerationsApi[":id"];
export type GenerationPage = InferResponseType<GenerationsApi["$get"], 200>;
export type GenerationSummary = GenerationPage["items"][number];
export type GenerationListQuery = InferRequestType<
	GenerationsApi["$get"]
>["query"];
export type GenerationSnapshot = InferResponseType<GenerationApi["$get"], 200>;
export type GenerationRaw = InferResponseType<
	GenerationApi["calls"][":call"]["raw"]["$get"],
	200
>;
export type ModelContext = InferResponseType<
	GenerationApi["calls"][":call"]["context"]["$get"],
	200
>;
export type ModelContextMessage = ModelContext["messages"][number];
export type LlmCallTokens = InferResponseType<
	GenerationApi["calls"][":call"]["tokens"]["$get"],
	200
>;
export type TokenEstimate = LlmCallTokens["input"]["system"][number];
export type ModelContextPart = ModelContextMessage["parts"][number];
export type Provider = InferResponseType<
	typeof client.api.providers.$get,
	200
>[number];
export type ModelList = InferResponseType<
	(typeof client.api.providers)[":id"]["models"]["$get"],
	200
>;
type ChatGptApi = (typeof client.api.providers)[":id"]["chatgpt"];
export type ChatGptStatus = InferResponseType<ChatGptApi["$get"], 200>;
export type ChatGptLogin = InferResponseType<ChatGptApi["login"]["$post"], 200>;
export type Preset = InferResponseType<
	typeof client.api.presets.$get,
	200
>[number];
export type ProviderType = Provider["type"];
export type ProviderBody = InferRequestType<
	(typeof client.api.providers)[":id"]["$put"]
>["json"];
export type ConfigStatus = InferResponseType<
	typeof client.api.config.status.$get,
	200
>;
export type AppSettingsPatch = InferRequestType<
	typeof client.api.config.app.$patch
>["json"];
export type LlmCall = GenerationSnapshot["llmCalls"][number];
export type ToolRun = GenerationSnapshot["toolRuns"][number];
export type SearchPage = InferResponseType<typeof client.api.search.$get, 200>;
export type SearchItem = SearchPage["items"][number];
export type SearchHit = SearchItem["hits"][number];
export type Project = InferResponseType<
	(typeof client.api.projects)[":id"]["$get"],
	200
>;
export type ProjectPatch = InferRequestType<
	(typeof client.api.projects)[":id"]["$patch"]
>["json"];
type ProjectDocumentsApi = (typeof client.api.projects)[":id"]["documents"];
export type ProjectDocument = InferResponseType<
	ProjectDocumentsApi["$get"],
	200
>["items"][number];
export type ProjectDocumentDetail = InferResponseType<
	ProjectDocumentsApi[":documentId"]["$get"],
	200
>;
export type ProjectDocumentPatch = InferRequestType<
	ProjectDocumentsApi[":documentId"]["$patch"]
>["json"];
