import type { Config } from "../config/schema.ts";
import { getConversation, updateConversation } from "../db/conversations.ts";
import type { Db } from "../db/database.ts";
import type { Generation } from "../db/schema.ts";
import { errorMessage } from "../error-message.ts";
import type { Logger } from "../logger.ts";
import { type GenerationSettings, presetToSettings } from "../settings.ts";
import type { ContentPart } from "../shared/json.ts";
import { createGenerationRecord } from "./prepare.ts";
import type { GenerationConfigSource } from "./runner.ts";

export const TITLE_SYSTEM_PROMPT =
	"You write titles for chat conversations. Reply with a short title (at most 8 words) that summarizes the conversation, in the language the user writes in. Reply with the title only: no quotes, no trailing punctuation, no explanation.";

// Appended as the final user message so that every provider receives a
// conversation ending with a user turn.
export const TITLE_REQUEST = "Write a title for the conversation above.";

// Reasoning models spend output tokens on reasoning before the title, so the
// limit leaves room for it; normalizeTitle bounds the title itself.
export const TITLE_MAX_OUTPUT_TOKENS = 2048;
export const TITLE_MAX_LENGTH = 100;

// The configured title preset if it exists (with the default instruction
// when it has no system prompt); otherwise the reply's provider, model and
// params with the fixed instruction and a bounded output limit.
export function titleGenerationSettings(
	reply: GenerationSettings,
	config: Pick<Config, "presets" | "titleGeneration">,
): GenerationSettings {
	const presetId = config.titleGeneration?.presetId;
	const preset =
		presetId === undefined
			? undefined
			: config.presets.find((p) => p.id === presetId);
	if (preset !== undefined) {
		const settings = presetToSettings(preset);
		return settings.system === undefined
			? { ...settings, system: TITLE_SYSTEM_PROMPT }
			: settings;
	}
	return {
		provider: reply.provider,
		model: reply.model,
		system: TITLE_SYSTEM_PROMPT,
		params: { ...reply.params, maxOutputTokens: TITLE_MAX_OUTPUT_TOKENS },
	};
}

// Takes the first non-empty line and strips decorations models tend to add.
export function normalizeTitle(text: string): string | null {
	const line = text
		.split("\n")
		.map((l) => l.trim())
		.find((l) => l !== "");
	if (line === undefined) return null;
	const title = line
		.replace(/^#+\s*/, "")
		.replace(/^title\s*:\s*/i, "")
		.replace(/^(\*\*|__)(.*)\1$/, "$2")
		.replace(/^["'「『“‘](.*)["'」』”’]$/, "$1")
		.replace(/\s+/g, " ")
		.trim();
	if (title === "") return null;
	return title.length > TITLE_MAX_LENGTH
		? title.slice(0, TITLE_MAX_LENGTH).trimEnd()
		: title;
}

// Saves the title from a title generation's output, unless the conversation
// has been named meanwhile.
export function saveTitle(
	db: Db,
	conversationId: string,
	parts: readonly ContentPart[],
): void {
	const title = normalizeTitle(
		parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join(""),
	);
	if (title === null) return;
	const conversation = getConversation(db, conversationId);
	// The user may have named the conversation in the meantime.
	if (conversation?.title !== null) return;
	updateConversation(db, conversationId, { title });
}

export type TitleGenerationsOptions = {
	db: Db;
	config: Pick<GenerationConfigSource, "getConfig">;
	now: () => number;
	logger: Logger;
	// Runs the generation; resolves once it has been finalized.
	start: (generation: Generation) => Promise<void>;
};

// Starts title generations, at most one per conversation at a time.
export class TitleGenerations {
	readonly #options: TitleGenerationsOptions;
	readonly #conversations = new Set<string>();

	constructor(options: TitleGenerationsOptions) {
		this.#options = options;
	}

	// Called after a reply completed: starts a title generation if the
	// conversation is untitled. Failures here never affect the reply.
	startAfterReply(reply: Generation, assistantMessageId: string): void {
		const { db, config, now, logger, start } = this.#options;
		const { conversationId } = reply;
		if (this.#conversations.has(conversationId)) return;
		try {
			const conversation = getConversation(db, conversationId);
			if (conversation === undefined || conversation.title !== null) return;
			const currentConfig = config.getConfig();
			const generation = createGenerationRecord(db, currentConfig, {
				conversationId,
				purpose: "title",
				settings: titleGenerationSettings(reply.settings, currentConfig),
				lastMessageId: assistantMessageId,
				now: now(),
			});
			this.#conversations.add(conversationId);
			start(generation).finally(() => {
				this.#conversations.delete(conversationId);
			});
		} catch (error) {
			logger.warn(
				`Failed to start title generation for conversation ${conversationId}: ${errorMessage(error)}`,
			);
		}
	}
}
