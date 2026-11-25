import type { Config } from "../config/schema.ts";
import { type GenerationSettings, presetToSettings } from "../settings.ts";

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
