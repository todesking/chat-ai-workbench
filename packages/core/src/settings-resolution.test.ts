import type { GenerationSettings, MessageRole, Preset } from "@caw/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createConversation, updateConversation } from "./db/conversations.ts";
import { type Db, openMemoryDatabase } from "./db/database.ts";
import { createGeneration } from "./db/generations.ts";
import { addMessage } from "./db/messages.ts";
import { createProject, updateProject } from "./db/projects.ts";
import {
	findAncestorGeneration,
	resolveEffectiveSettings,
	resolveGenerationSettings,
	type SettingsContext,
} from "./settings-resolution.ts";

const preset: Preset = {
	id: "preset-1",
	name: "Default",
	settings: { provider: "anthropic", model: "claude-p", system: "From preset" },
};

const conversationDefault: GenerationSettings = {
	provider: "openai",
	model: "gpt-default",
};

let db: Db;
let conversationId: string;
let context: SettingsContext;
let clock = 0;

beforeEach(() => {
	db = openMemoryDatabase();
	conversationId = createConversation(db, { now: 1 }).id;
	context = { db, config: { presets: [preset], defaultPresetId: preset.id } };
	clock = 10;
});

afterEach(() => {
	db.$client.close();
});

function generation(settings: GenerationSettings): string {
	clock += 1;
	return createGeneration(db, {
		conversationId,
		purpose: "reply",
		settings,
		providerSnapshot: { type: "anthropic" },
		inputMessageIds: [],
		now: clock,
	}).id;
}

function message(
	parentId: string | null,
	role: MessageRole,
	generationId?: string,
): string {
	clock += 1;
	return addMessage(db, {
		conversationId,
		parentId,
		role,
		content: [{ type: "text", text: `${role} ${clock}` }],
		generationId,
		now: clock,
	}).id;
}

function settingsAt(model: string): GenerationSettings {
	return { provider: "anthropic", model };
}

describe("resolveEffectiveSettings", () => {
	it("uses the nearest ancestor generation snapshot", () => {
		const g1 = generation(settingsAt("m1"));
		const g2 = generation({ ...settingsAt("m2"), system: "s2" });
		const u1 = message(null, "user");
		const a1 = message(u1, "assistant", g1);
		const u2 = message(a1, "user");
		const a2 = message(u2, "assistant", g2);
		const u3 = message(a2, "user");

		expect(resolveEffectiveSettings(context, conversationId, u3)).toEqual({
			settings: { ...settingsAt("m2"), system: "s2" },
			source: { type: "generation", generationId: g2, messageId: a2 },
		});
		expect(resolveEffectiveSettings(context, conversationId, a2)).toEqual({
			settings: { ...settingsAt("m2"), system: "s2" },
			source: { type: "generation", generationId: g2, messageId: a2 },
		});
		expect(resolveEffectiveSettings(context, conversationId, u2)).toEqual({
			settings: settingsAt("m1"),
			source: { type: "generation", generationId: g1, messageId: a1 },
		});
	});

	it("follows only the branch being extended", () => {
		const g1 = generation(settingsAt("left"));
		const g2 = generation(settingsAt("right"));
		const u1 = message(null, "user");
		const left = message(u1, "assistant", g1);
		const right = message(u1, "assistant", g2);
		const leftChild = message(left, "user");
		const rightChild = message(right, "user");

		expect(
			resolveEffectiveSettings(context, conversationId, leftChild).settings
				.model,
		).toBe("left");
		expect(
			resolveEffectiveSettings(context, conversationId, rightChild).settings
				.model,
		).toBe("right");
	});

	it("skips assistant messages without a generation", () => {
		const g1 = generation(settingsAt("m1"));
		const u1 = message(null, "user");
		const a1 = message(u1, "assistant", g1);
		const u2 = message(a1, "user");
		const manual = message(u2, "assistant");
		const u3 = message(manual, "user");

		expect(resolveEffectiveSettings(context, conversationId, u3)).toMatchObject(
			{
				settings: settingsAt("m1"),
				source: { type: "generation", messageId: a1 },
			},
		);
	});

	it("falls back to the conversation default when only user messages precede", () => {
		updateConversation(db, conversationId, {
			defaultSettings: conversationDefault,
		});
		const u1 = message(null, "user");
		const u2 = message(u1, "user");
		const u3 = message(u2, "user");

		for (const parentId of [u3, u1, null]) {
			expect(
				resolveEffectiveSettings(context, conversationId, parentId),
			).toEqual({
				settings: conversationDefault,
				source: { type: "conversation" },
			});
		}
	});

	it("falls back to the conversation default when assistant messages have no generation", () => {
		updateConversation(db, conversationId, {
			defaultSettings: conversationDefault,
		});
		const u1 = message(null, "user");
		const a1 = message(u1, "assistant");

		expect(resolveEffectiveSettings(context, conversationId, a1)).toEqual({
			settings: conversationDefault,
			source: { type: "conversation" },
		});
	});

	it("falls back to the default preset with its presetId", () => {
		const u1 = message(null, "user");

		for (const parentId of [u1, null]) {
			expect(
				resolveEffectiveSettings(context, conversationId, parentId),
			).toEqual({
				settings: { ...preset.settings, presetId: preset.id },
				source: { type: "preset", presetId: preset.id },
			});
		}
	});

	it("fails with settings_not_configured when nothing is available", () => {
		context.config = { presets: [preset] };
		expect(() =>
			resolveEffectiveSettings(context, conversationId, null),
		).toThrow(
			expect.objectContaining({
				name: "SettingsError",
				code: "settings_not_configured",
			}),
		);

		context.config = { presets: [], defaultPresetId: "deleted" };
		expect(() =>
			resolveEffectiveSettings(context, conversationId, null),
		).toThrow(
			expect.objectContaining({
				name: "SettingsError",
				code: "settings_not_configured",
				message: expect.stringContaining("deleted"),
			}),
		);
	});

	it("uses the preset of the conversation's project after the conversation default", () => {
		const projectPreset: Preset = {
			id: "project-preset",
			name: "Project",
			settings: { provider: "openai", model: "gpt-project" },
		};
		context.config = {
			presets: [preset, projectPreset],
			defaultPresetId: preset.id,
		};
		const project = createProject(db, {
			name: "p",
			presetId: projectPreset.id,
		});
		updateConversation(db, conversationId, { projectId: project.id });
		const u1 = message(null, "user");

		for (const parentId of [u1, null]) {
			expect(
				resolveEffectiveSettings(context, conversationId, parentId),
			).toEqual({
				settings: { ...projectPreset.settings, presetId: projectPreset.id },
				source: { type: "preset", presetId: projectPreset.id },
			});
		}

		// An ancestor generation and the conversation default come first.
		const a1 = message(u1, "assistant", generation(settingsAt("m1")));
		expect(
			resolveEffectiveSettings(context, conversationId, a1).source,
		).toEqual(expect.objectContaining({ type: "generation" }));
		updateConversation(db, conversationId, {
			defaultSettings: conversationDefault,
		});
		expect(resolveEffectiveSettings(context, conversationId, null)).toEqual({
			settings: conversationDefault,
			source: { type: "conversation" },
		});

		// A project without a preset falls back to the default preset.
		updateConversation(db, conversationId, { defaultSettings: null });
		updateProject(db, project.id, { presetId: null });
		expect(resolveEffectiveSettings(context, conversationId, null)).toEqual({
			settings: { ...preset.settings, presetId: preset.id },
			source: { type: "preset", presetId: preset.id },
		});
	});

	it("fails with settings_not_configured when the project's preset does not exist", () => {
		const project = createProject(db, { name: "p", presetId: "deleted" });
		updateConversation(db, conversationId, { projectId: project.id });
		expect(() =>
			resolveEffectiveSettings(context, conversationId, null),
		).toThrow(
			expect.objectContaining({
				name: "SettingsError",
				code: "settings_not_configured",
				message: expect.stringContaining("deleted"),
			}),
		);
	});

	it("tells whether the missing preset is the project's or the default one", () => {
		context.config = { presets: [], defaultPresetId: "default" };
		expect(() =>
			resolveEffectiveSettings(context, conversationId, null),
		).toThrow("No generation settings: default preset default does not exist");
		const project = createProject(db, { name: "p", presetId: "deleted" });
		updateConversation(db, conversationId, { projectId: project.id });
		expect(() =>
			resolveEffectiveSettings(context, conversationId, null),
		).toThrow(
			"No generation settings: the project's preset deleted does not exist",
		);
	});

	it("rejects unknown conversations and foreign parents", () => {
		expect(() => resolveEffectiveSettings(context, "missing", null)).toThrow(
			expect.objectContaining({ name: "RepositoryError", code: "not_found" }),
		);
		expect(() =>
			resolveEffectiveSettings(context, conversationId, "missing"),
		).toThrow(
			expect.objectContaining({
				name: "RepositoryError",
				code: "invalid_reference",
			}),
		);
		const other = createConversation(db, { now: 2 }).id;
		const foreign = addMessage(db, {
			conversationId: other,
			parentId: null,
			role: "user",
			content: [],
			now: 3,
		}).id;
		expect(() =>
			resolveEffectiveSettings(context, conversationId, foreign),
		).toThrow(expect.objectContaining({ code: "invalid_reference" }));
	});
});

describe("findAncestorGeneration", () => {
	function found(messageId: string) {
		const result = findAncestorGeneration(db, messageId);
		return (
			result && {
				generationId: result.generation.id,
				messageId: result.message.id,
			}
		);
	}

	it("finds the generation of the nearest assistant message at or above", () => {
		const g1 = generation(settingsAt("m1"));
		const g2 = generation(settingsAt("m2"));
		const u1 = message(null, "user");
		const a1 = message(u1, "assistant", g1);
		const u2 = message(a1, "user");
		const a2 = message(u2, "assistant", g2);

		expect(found(u1)).toBeUndefined();
		expect(found(a1)).toEqual({ generationId: g1, messageId: a1 });
		expect(found(u2)).toEqual({ generationId: g1, messageId: a1 });
		expect(found(a2)).toEqual({ generationId: g2, messageId: a2 });
		expect(found("missing")).toBeUndefined();
	});

	it("skips assistant messages without a generation or whose generation is gone", () => {
		const g1 = generation(settingsAt("m1"));
		const g2 = generation(settingsAt("m2"));
		const u1 = message(null, "user");
		const a1 = message(u1, "assistant", g1);
		const u2 = message(a1, "user");
		const manual = message(u2, "assistant");
		const u3 = message(manual, "user");
		const a3 = message(u3, "assistant", g2);
		const u4 = message(a3, "user");
		db.$client.pragma("foreign_keys = OFF");
		db.$client.prepare("DELETE FROM generations WHERE id = ?").run(g2);
		db.$client.pragma("foreign_keys = ON");

		expect(found(u4)).toEqual({ generationId: g1, messageId: a1 });
		expect(
			resolveEffectiveSettings(context, conversationId, u4).source,
		).toEqual({ type: "generation", generationId: g1, messageId: a1 });
	});

	it("goes on past the root of an aside", () => {
		const g1 = generation(settingsAt("m1"));
		const u1 = message(null, "user");
		const a1 = message(u1, "assistant", g1);
		clock += 1;
		const asideRoot = addMessage(db, {
			conversationId,
			parentId: a1,
			role: "user",
			content: [{ type: "text", text: "aside" }],
			aside: { quote: "quoted" },
			now: clock,
		}).id;

		expect(found(asideRoot)).toEqual({ generationId: g1, messageId: a1 });
	});
});

describe("resolveGenerationSettings", () => {
	it("applies the patch to the effective settings by default", () => {
		const g1 = generation({
			provider: "anthropic",
			model: "m1",
			system: "s1",
			params: { temperature: 0.5, topP: 0.9 },
		});
		const u1 = message(null, "user");
		const a1 = message(u1, "assistant", g1);
		const u2 = message(a1, "user");

		expect(
			resolveGenerationSettings(context, conversationId, u2, {
				patch: {
					model: "m2",
					system: null,
					params: { topP: null, maxOutputTokens: 256 },
				},
			}),
		).toEqual({
			provider: "anthropic",
			model: "m2",
			params: { temperature: 0.5, maxOutputTokens: 256 },
		});
		expect(resolveGenerationSettings(context, conversationId, u2)).toEqual({
			provider: "anthropic",
			model: "m1",
			system: "s1",
			params: { temperature: 0.5, topP: 0.9 },
		});
	});

	it("fails with invalid_settings when the patch violates the schema", () => {
		expect(() =>
			resolveGenerationSettings(context, conversationId, null, {
				patch: { provider: null },
			}),
		).toThrow(
			expect.objectContaining({
				name: "SettingsError",
				code: "invalid_settings",
				issues: [expect.objectContaining({ path: ["provider"] })],
			}),
		);
		expect(() =>
			resolveGenerationSettings(context, conversationId, null, {
				patch: { params: { temperature: "hot" } },
			}),
		).toThrow(expect.objectContaining({ code: "invalid_settings" }));
	});

	it("starts from the snapshot of a generation, also of another conversation", () => {
		const own = conversationId;
		conversationId = createConversation(db, { now: 2 }).id;
		const g1 = generation({ ...settingsAt("other"), system: "s" });
		conversationId = own;
		const u1 = message(null, "user");
		const base = { type: "generation", generationId: g1 } as const;

		expect(resolveGenerationSettings(context, own, u1, { base })).toEqual({
			...settingsAt("other"),
			system: "s",
		});
		expect(
			resolveGenerationSettings(context, own, u1, {
				base,
				patch: { system: null, maxSteps: 2 },
			}),
		).toEqual({ ...settingsAt("other"), maxSteps: 2 });
	});

	it("starts from the current values of a preset", () => {
		const g1 = generation({ ...settingsAt("m1"), presetId: preset.id });
		const a1 = message(message(null, "user"), "assistant", g1);
		const base = { type: "preset", presetId: preset.id } as const;

		expect(
			resolveGenerationSettings(context, conversationId, a1, { base }),
		).toEqual({ ...preset.settings, presetId: preset.id });
		expect(
			resolveGenerationSettings(context, conversationId, a1, {
				base,
				patch: { model: "m2" },
			}),
		).toEqual({ ...preset.settings, presetId: preset.id, model: "m2" });
	});

	it("rejects an unknown generation or preset", () => {
		for (const base of [
			{ type: "generation", generationId: "missing" },
			{ type: "preset", presetId: "missing" },
		] as const) {
			expect(() =>
				resolveGenerationSettings(context, conversationId, null, { base }),
			).toThrow(
				expect.objectContaining({
					name: "RepositoryError",
					code: "invalid_reference",
				}),
			);
		}
	});
});
