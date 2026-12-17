import { getConversation } from "./db/conversations.ts";
import type { Db } from "./db/database.ts";
import { RepositoryError } from "./db/errors.ts";
import { getGeneration } from "./db/generations.ts";
import { getPathToRoot } from "./db/messages.ts";
import { getProject } from "./db/projects.ts";
import type { Generation, Message } from "./db/schema.ts";
import type { Config } from "./shared/config.ts";
import { presetToSettings } from "./shared/config.ts";
import type { JsonValue } from "./shared/json-value.ts";
import {
	applySettingsChanges,
	type GenerationSettings,
	SettingsError,
} from "./shared/settings.ts";

export type SettingsContext = {
	db: Db;
	config: Pick<Config, "presets" | "defaultPresetId">;
};

export type EffectiveSettingsSource =
	| { type: "generation"; generationId: string; messageId: string }
	| { type: "conversation" }
	| { type: "preset"; presetId: string };

export type EffectiveSettings = {
	settings: GenerationSettings;
	source: EffectiveSettingsSource;
};

// What a generation's settings start from.
export type SettingsBase =
	// The effective settings at the generation's position.
	| { type: "position" }
	// The snapshot of a generation, of any conversation.
	| { type: "generation"; generationId: string }
	// The current values of a preset.
	| { type: "preset"; presetId: string };

export type SettingsRequest = {
	// Defaults to the position.
	base?: SettingsBase;
	// A JSON Merge Patch applied to the base.
	patch?: JsonValue;
};

export type AncestorGeneration = {
	generation: Generation;
	message: Message;
};

// The generation of the nearest assistant message at or above `messageId`
// whose generation still exists (asides included: the search goes on past
// an aside's root).
export function findAncestorGeneration(
	db: Db,
	messageId: string,
): AncestorGeneration | undefined {
	return nearestGenerationOnPath(db, getPathToRoot(db, messageId));
}

function nearestGenerationOnPath(
	db: Db,
	path: Message[],
): AncestorGeneration | undefined {
	for (const message of path.toReversed()) {
		if (message.role !== "assistant" || message.generationId === null) {
			continue;
		}
		const generation = getGeneration(db, message.generationId);
		if (generation !== undefined) return { generation, message };
	}
	return undefined;
}

// The settings a new generation under `parentId` (null for a new root)
// starts from: the nearest ancestor assistant message with a generation,
// then the conversation's default settings, then the preset of the
// conversation's project, then the default preset.
export function resolveEffectiveSettings(
	{ db, config }: SettingsContext,
	conversationId: string,
	parentId: string | null,
): EffectiveSettings {
	const conversation = getConversation(db, conversationId);
	if (conversation === undefined) {
		throw new RepositoryError(
			"not_found",
			`conversation ${conversationId} not found`,
		);
	}
	if (parentId !== null) {
		const path = getPathToRoot(db, parentId);
		if (path.at(-1)?.conversationId !== conversationId) {
			throw new RepositoryError(
				"invalid_reference",
				`message ${parentId} does not belong to conversation ${conversationId}`,
			);
		}
		const found = nearestGenerationOnPath(db, path);
		if (found !== undefined) {
			return {
				settings: found.generation.settings,
				source: {
					type: "generation",
					generationId: found.generation.id,
					messageId: found.message.id,
				},
			};
		}
	}
	if (conversation.defaultSettings !== null) {
		return {
			settings: conversation.defaultSettings,
			source: { type: "conversation" },
		};
	}
	const projectPresetId =
		conversation.projectId === null
			? null
			: getProject(db, conversation.projectId).presetId;
	if (projectPresetId !== null) {
		const preset = config.presets.find((p) => p.id === projectPresetId);
		if (preset === undefined) {
			throw new SettingsError(
				"settings_not_configured",
				`No generation settings: the project's preset ${projectPresetId} does not exist`,
			);
		}
		return {
			settings: presetToSettings(preset),
			source: { type: "preset", presetId: projectPresetId },
		};
	}
	const presetId = config.defaultPresetId;
	if (presetId === undefined) {
		throw new SettingsError(
			"settings_not_configured",
			"No generation settings: no ancestor generation, conversation default or default preset",
		);
	}
	const preset = config.presets.find((p) => p.id === presetId);
	if (preset === undefined) {
		throw new SettingsError(
			"settings_not_configured",
			`No generation settings: default preset ${presetId} does not exist`,
		);
	}
	return {
		settings: presetToSettings(preset),
		source: { type: "preset", presetId },
	};
}

function resolveBaseSettings(
	context: SettingsContext,
	conversationId: string,
	parentId: string | null,
	base: SettingsBase,
): GenerationSettings {
	switch (base.type) {
		case "position":
			return resolveEffectiveSettings(context, conversationId, parentId)
				.settings;
		case "generation": {
			const generation = getGeneration(context.db, base.generationId);
			if (generation === undefined) {
				throw new RepositoryError(
					"invalid_reference",
					`generation ${base.generationId} not found`,
				);
			}
			return generation.settings;
		}
		case "preset": {
			const preset = context.config.presets.find((p) => p.id === base.presetId);
			if (preset === undefined) {
				throw new RepositoryError(
					"invalid_reference",
					`preset ${base.presetId} not found`,
				);
			}
			return presetToSettings(preset);
		}
	}
}

// The settings a generation under `parentId` actually uses: the base with
// the patch applied and validated.
export function resolveGenerationSettings(
	context: SettingsContext,
	conversationId: string,
	parentId: string | null,
	{ base = { type: "position" }, patch }: SettingsRequest = {},
): GenerationSettings {
	return applySettingsChanges(
		resolveBaseSettings(context, conversationId, parentId, base),
		patch,
	);
}
