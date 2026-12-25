import {
	type CreateGenerationInput,
	createGeneration,
} from "@caw/core/testing";
import { PostMessagesResultSchema } from "@caw/shared";
import { expectJson, type TestContext } from "../test-helpers.ts";

export function text(value: string) {
	return [{ type: "text" as const, text: value }];
}

export async function send(
	t: TestContext,
	conversationId: string,
	userText = "hi",
	parentId: string | null = null,
) {
	const result = await expectJson(
		t.json("POST", `/api/conversations/${conversationId}/messages`, {
			parentId,
			message: { role: "user", content: text(userText) },
			generate: {},
		}),
		201,
		PostMessagesResultSchema,
	);
	const stream = await t.nextStream();
	const [user, assistant] = result.messages;
	if (!user || !assistant || !result.generation) throw new Error("no reply");
	return { user, assistant, generationId: result.generation.id, stream };
}

export function addGeneration(
	t: TestContext,
	conversationId: string,
	input: Partial<CreateGenerationInput> & { provider?: string; model?: string },
) {
	const { provider = "mock", model = "model-1", ...rest } = input;
	return createGeneration(t.db, {
		conversationId,
		purpose: "reply",
		settings: { provider, model },
		providerSnapshot: { type: "openai" },
		inputMessageIds: [],
		...rest,
	}).id;
}
