import type { AppType } from "@caw/server";
import { hc, parseResponse } from "hono/client";

// A typed API client for seeding data. Requests carry no Origin, which the
// server accepts.
export function apiClient(baseURL: string) {
	return hc<AppType>(baseURL);
}

export type ApiClient = ReturnType<typeof apiClient>;

export async function createConversation(api: ApiClient) {
	return parseResponse(api.api.conversations.$post({ json: {} }));
}

// Posts a user message and starts its reply with the conversation's
// settings (the default preset unless changed).
export async function sendMessage(
	api: ApiClient,
	conversationId: string,
	parentId: string | null,
	text: string,
) {
	return parseResponse(
		api.api.conversations[":id"].messages.$post({
			param: { id: conversationId },
			json: {
				parentId,
				message: { role: "user", content: [{ type: "text", text }] },
				generate: {},
			},
		}),
	);
}
