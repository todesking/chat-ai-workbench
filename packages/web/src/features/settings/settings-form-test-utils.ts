import type { GenerationSettings } from "@caw/shared";

export const base: GenerationSettings = {
	provider: "openai",
	model: "gpt-x",
	presetId: "p1",
	system: "Be brief.",
	params: { temperature: 0.7, maxOutputTokens: 1000, stopSequences: ["END"] },
	providerOptions: { openai: { reasoningEffort: "low" } },
	extraBody: { foo: { bar: 1 } },
};
