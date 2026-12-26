import {
	type Config,
	type ContentPart,
	findPreset,
	type GenerationSettings,
	presetToSettings,
} from "@caw/shared";
import { getConversation, updateConversation } from "../db/conversations.ts";
import type { Db } from "../db/database.ts";
import { RepositoryError } from "../db/errors.ts";
import { hasAsideAncestor } from "../db/message-tree.ts";
import { getMessage, getMessageStatus } from "../db/messages.ts";
import type { Generation } from "../db/schema.ts";
import { errorMessage } from "../error-message.ts";
import type { Logger } from "../logger.ts";
import { resolveGenerationSettings } from "../settings-resolution.ts";
import { GenerationRequestError } from "./errors.ts";
import type { GenerationPlan } from "./plan.ts";
import { createGenerationRecord } from "./prepare.ts";
import type { GenerationConfigSource } from "./types.ts";

export const TITLE_SYSTEM_PROMPT =
	"You write titles for chat conversations. Reply with a short title (at most 8 words) that summarizes the conversation, in the language the user writes in. Reply with the title only: no quotes, no trailing punctuation, no explanation.";

// Reasoning models spend output tokens on reasoning before the title, so the
// limit leaves room for it; normalizeTitle bounds the title itself.
export const TITLE_MAX_OUTPUT_TOKENS = 2048;
export const TITLE_MAX_LENGTH = 100;

// The configured title preset if it exists (with the default instruction
// when it has no system prompt).
function titlePresetSettings(
	config: Pick<Config, "presets" | "titleGeneration">,
): GenerationSettings | undefined {
	const presetId = config.titleGeneration?.presetId;
	const preset =
		presetId === undefined ? undefined : findPreset(config.presets, presetId);
	if (preset === undefined) return undefined;
	const settings = presetToSettings(preset);
	return settings.system === undefined
		? { ...settings, system: TITLE_SYSTEM_PROMPT }
		: settings;
}

// The base settings' provider, model and params with the fixed instruction
// and a bounded output limit.
function inheritedTitleSettings(base: GenerationSettings): GenerationSettings {
	return {
		provider: base.provider,
		model: base.model,
		system: TITLE_SYSTEM_PROMPT,
		params: { ...base.params, maxOutputTokens: TITLE_MAX_OUTPUT_TOKENS },
	};
}

// The configured title preset if it exists (with the default instruction
// when it has no system prompt); otherwise the reply's provider, model and
// params with the fixed instruction and a bounded output limit.
export function titleGenerationSettings(
	reply: GenerationSettings,
	config: Pick<Config, "presets" | "titleGeneration">,
): GenerationSettings {
	return titlePresetSettings(config) ?? inheritedTitleSettings(reply);
}

// The settings without what makes OpenAI compact the history, which only pays
// off in a conversation that goes on.
export function withoutCompaction(
	settings: GenerationSettings,
): GenerationSettings {
	const { compactThreshold: _, ...rest } = settings;
	const { providerOptions } = rest;
	if (providerOptions?.openai?.contextManagement === undefined) return rest;
	const { contextManagement: _removed, ...openai } = providerOptions.openai;
	return { ...rest, providerOptions: { ...providerOptions, openai } };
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

// Saves the title from a title generation's output, unless the
// conversation's title has changed since the generation started
// (`titleBefore`).
export function saveTitle(
	db: Db,
	conversationId: string,
	parts: readonly ContentPart[],
	titleBefore: string | null,
): void {
	const title = normalizeTitle(
		parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join(""),
	);
	if (title === null) return;
	const conversation = getConversation(db, conversationId);
	// The user may have named the conversation in the meantime.
	if (conversation === undefined || conversation.title !== titleBefore) return;
	updateConversation(db, conversationId, { title });
}

// A title generation never uses tools, whatever its settings. The result is
// saved only if the conversation's title is still `titleBefore`.
function titlePlan(
	db: Db,
	{ conversationId, settings }: Generation,
	titleBefore: string | null,
): GenerationPlan {
	return {
		prefetch: undefined,
		tools: undefined,
		callSettings: withoutCompaction(settings),
		elideToolResultsThreshold: undefined,
		usesProjectContext: false,
		saveResult: (parts) => saveTitle(db, conversationId, parts, titleBefore),
	};
}

export type TitleGenerationsOptions = {
	db: Db;
	config: Pick<GenerationConfigSource, "getConfig">;
	now: () => number;
	logger: Logger;
	// Runs the generation; resolves once it has been finalized.
	start: (generation: Generation, plan: GenerationPlan) => Promise<void>;
};

// Starts title generations, at most one per conversation at a time.
export class TitleGenerations {
	readonly #options: TitleGenerationsOptions;
	readonly #conversations = new Set<string>();

	constructor(options: TitleGenerationsOptions) {
		this.#options = options;
	}

	// Called after a reply completed: starts a title generation if the
	// conversation is untitled and the reply is not inside an aside. Failures here never affect the reply.
	startAfterReply(reply: Generation, assistantMessageId: string): void {
		const { db, config, now, logger } = this.#options;
		const { conversationId } = reply;
		if (this.#conversations.has(conversationId)) return;
		try {
			const conversation = getConversation(db, conversationId);
			if (conversation === undefined || conversation.title !== null) return;
			// A reply inside an aside would title the conversation after it.
			if (hasAsideAncestor(db, assistantMessageId)) return;
			const currentConfig = config.getConfig();
			const generation = createGenerationRecord(db, currentConfig, {
				conversationId,
				purpose: "title",
				settings: titleGenerationSettings(reply.settings, currentConfig),
				lastMessageId: assistantMessageId,
				now: now(),
			});
			this.#run(generation, null);
		} catch (error) {
			logger.warn(
				`Failed to start title generation for conversation ${conversationId}: ${errorMessage(error)}`,
			);
		}
	}

	// Started by the user: titles the conversation from its displayed branch
	// (up to the active leaf), replacing the current title unless it changes
	// meanwhile. Throws GenerationRequestError, RepositoryError or
	// SettingsError when the generation cannot start.
	regenerate(conversationId: string): Generation {
		const { db, config, now } = this.#options;
		if (this.#conversations.has(conversationId)) {
			throw new GenerationRequestError(
				"title_generation_running",
				`A title generation of conversation ${conversationId} is already running`,
			);
		}
		const currentConfig = config.getConfig();
		const { generation, titleBefore } = db.transaction(() => {
			const conversation = getConversation(db, conversationId);
			if (conversation === undefined || conversation.deletedAt !== null) {
				throw new RepositoryError(
					"not_found",
					`conversation ${conversationId} not found`,
				);
			}
			const leaf =
				conversation.activeLeafId === null
					? undefined
					: getMessage(db, conversation.activeLeafId);
			if (leaf === undefined) {
				throw new GenerationRequestError(
					"empty_conversation",
					`Conversation ${conversationId} has no messages`,
				);
			}
			if (getMessageStatus(db, leaf) === "running") {
				throw new GenerationRequestError(
					"parent_streaming",
					`Message ${leaf.id} is still being generated`,
				);
			}
			const settings =
				titlePresetSettings(currentConfig) ??
				inheritedTitleSettings(
					resolveGenerationSettings(
						{ db, config: currentConfig },
						conversationId,
						leaf.id,
					),
				);
			return {
				generation: createGenerationRecord(db, currentConfig, {
					conversationId,
					purpose: "title",
					settings,
					lastMessageId: leaf.id,
					now: now(),
				}),
				titleBefore: conversation.title,
			};
		});
		this.#run(generation, titleBefore);
		return generation;
	}

	#run(generation: Generation, titleBefore: string | null): void {
		const { db, start } = this.#options;
		const { conversationId } = generation;
		const plan = titlePlan(db, generation, titleBefore);
		this.#conversations.add(conversationId);
		start(generation, plan).finally(() => {
			this.#conversations.delete(conversationId);
		});
	}
}
