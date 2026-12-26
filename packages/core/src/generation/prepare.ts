import type { Config, GenerationSettings, ProviderSnapshot } from "@caw/shared";
import { providerIn } from "../config/provider-in.ts";
import type { Db } from "../db/database.ts";
import { createGeneration } from "../db/generations.ts";
import { getMessagePath } from "../db/message-tree.ts";
import type { Generation } from "../db/schema.ts";
import { GenerationRequestError } from "./errors.ts";

function providerSnapshot(
	config: Config,
	providerName: string,
): ProviderSnapshot {
	const provider = providerIn(config, providerName);
	if (provider === undefined) {
		throw new GenerationRequestError(
			"provider_not_found",
			`Provider ${providerName} not found`,
		);
	}
	return {
		...(provider.name === undefined ? {} : { name: provider.name }),
		type: provider.type,
		...(provider.baseURL === undefined ? {} : { baseURL: provider.baseURL }),
	};
}

// Creates a generation whose input is the path from the root to
// `lastMessageId`.
export function createGenerationRecord(
	db: Db,
	config: Config,
	input: {
		conversationId: string;
		purpose: Generation["purpose"];
		settings: GenerationSettings;
		lastMessageId: string;
		now: number;
	},
): Generation {
	return createGeneration(db, {
		conversationId: input.conversationId,
		purpose: input.purpose,
		settings: input.settings,
		providerSnapshot: providerSnapshot(config, input.settings.provider),
		inputMessageIds: getMessagePath(db, input.lastMessageId).map((m) => m.id),
		now: input.now,
	});
}
