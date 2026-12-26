import type { AppType } from "@caw/server";
import type { ContentPart, JsonObject } from "@caw/shared";
import { expect } from "@playwright/test";
import { hc, parseResponse } from "hono/client";

// A typed API client for seeding data. Requests carry no Origin, which the
// server accepts.
export function apiClient(baseURL: string) {
	return hc<AppType>(baseURL);
}

export type ApiClient = ReturnType<typeof apiClient>;

export async function createConversation(
	api: ApiClient,
	body: { title?: string; projectId?: string } = {},
) {
	return parseResponse(api.api.conversations.$post({ json: body }));
}

export async function getConversation(api: ApiClient, conversationId: string) {
	return parseResponse(
		api.api.conversations[":id"].$get({ param: { id: conversationId } }),
	);
}

// The `generate` member of a message post: the position's effective settings
// (the default preset unless changed), with `patch` (a JSON Merge Patch)
// applied when given.
function generate(patch: JsonObject | undefined) {
	return patch === undefined ? {} : { patch };
}

// Posts a user message and starts its reply.
export async function sendMessage(
	api: ApiClient,
	conversationId: string,
	parentId: string | null,
	text: string,
	patch?: JsonObject,
) {
	return parseResponse(
		api.api.conversations[":id"].messages.$post({
			param: { id: conversationId },
			json: {
				parentId,
				message: { role: "user", content: [{ type: "text", text }] },
				generate: generate(patch),
			},
		}),
	);
}

// Posts the root of an aside about `quote` under the reply `sourceId` and
// starts its reply.
export async function sendAside(
	api: ApiClient,
	conversationId: string,
	sourceId: string,
	quote: string,
	text: string,
) {
	return parseResponse(
		api.api.conversations[":id"].messages.$post({
			param: { id: conversationId },
			json: {
				parentId: sourceId,
				message: {
					role: "user",
					content: [{ type: "text", text }],
					aside: { quote },
				},
				generate: {},
			},
		}),
	);
}

// Starts another reply to the user message `userMessageId` (a sibling of
// its existing replies).
export async function regenerate(
	api: ApiClient,
	conversationId: string,
	userMessageId: string,
	patch?: JsonObject,
) {
	return parseResponse(
		api.api.conversations[":id"].messages.$post({
			param: { id: conversationId },
			json: { parentId: userMessageId, generate: generate(patch) },
		}),
	);
}

// Polls the conversation until no message in it is being generated and
// `until` (if given) holds, and returns it.
export async function waitForConversation(
	api: ApiClient,
	conversationId: string,
	until: (
		conversation: Awaited<ReturnType<typeof getConversation>>,
	) => boolean = () => true,
) {
	let conversation: Awaited<ReturnType<typeof getConversation>> | undefined;
	await expect
		.poll(async () => {
			conversation = await getConversation(api, conversationId);
			return (
				conversation.messages.every(
					(m) => m.generation?.status !== "running",
				) && until(conversation)
			);
		})
		.toBe(true);
	if (conversation === undefined) throw new Error("Not polled");
	return conversation;
}

// The message of `role` in the result of a message post.
export function postedMessage(
	result: Awaited<ReturnType<typeof sendMessage>>,
	role: "user" | "assistant",
) {
	const message = result.messages.find((m) => m.role === role);
	if (message === undefined) throw new Error(`No ${role} message posted`);
	return message;
}

// A message of an imported conversation; without a `parentKey` it follows the
// message before it.
type ImportedMessage = {
	key: string;
	parentKey?: string | null;
	role: "user" | "assistant";
	content: ContentPart[] | string;
	aside?: { quote: string };
	model?: string;
};

// Adds a conversation last updated at `at` (now by default) without
// generating anything, showing the branch that ends with `activeLeafKey`
// (the last message by default). Gives the conversation's and, by key, the
// messages' ids.
export async function importConversation(
	api: ApiClient,
	{
		title,
		at = Date.now(),
		projectId,
		source = { service: "e2e", id: title },
		messages,
		activeLeafKey = messages.at(-1)?.key,
	}: {
		title: string;
		at?: number;
		projectId?: string;
		source?: { service: string; id: string };
		messages: readonly ImportedMessage[];
		activeLeafKey?: string;
	},
) {
	const result = await parseResponse(
		api.api.conversations.import.$post({
			json: {
				title,
				projectId,
				createdAt: at,
				updatedAt: at,
				source: { ...source, updatedAt: at },
				activeLeafKey: activeLeafKey ?? null,
				messages: messages.map(({ content, ...message }, index) => ({
					parentKey: messages[index - 1]?.key ?? null,
					...message,
					content:
						typeof content === "string"
							? [{ type: "text", text: content }]
							: content,
					createdAt: at,
				})),
			},
		}),
	);
	return {
		conversationId: result.conversation.id,
		messageIds: result.messageIds,
	};
}

export async function createProject(api: ApiClient, name: string) {
	return parseResponse(api.api.projects.$post({ json: { name } }));
}
