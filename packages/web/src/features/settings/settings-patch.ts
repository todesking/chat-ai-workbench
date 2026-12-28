import {
	applyMergePatch,
	createMergePatch,
	type GenerationSettings,
	GenerationSettingsSchema,
	type JsonObject,
	type JsonValue,
	MergePatchError,
} from "@caw/shared";
import { type FieldErrors, fieldOf } from "./settings-fields.ts";

function isJsonObject(value: JsonValue): value is JsonObject {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export type PatchResult =
	| { ok: true; patch: JsonObject }
	| { ok: false; errors: FieldErrors };

// The changes from `base` to `edited` as a JSON Merge Patch ({} when equal;
// a member that is no longer set becomes null).
export function settingsPatch(
	base: GenerationSettings,
	edited: GenerationSettings,
): PatchResult {
	try {
		const patch = createMergePatch(base, edited);
		return { ok: true, patch: isJsonObject(patch) ? patch : {} };
	} catch (error) {
		if (!(error instanceof MergePatchError)) throw error;
		const field = fieldOf(error.path) ?? "extraBody";
		return {
			ok: false,
			errors: {
				[field]: `${error.path.join(".")} cannot be set to null as a change`,
			},
		};
	}
}

export function isEmptyPatch(patch: JsonObject): boolean {
	return Object.keys(patch).length === 0;
}

function patched(
	base: GenerationSettings,
	patch: JsonObject,
): GenerationSettings | undefined {
	return GenerationSettingsSchema.safeParse(applyMergePatch(base, patch)).data;
}

// The base settings with the pending changes applied (the base when they do
// not give valid settings).
export function applyPatch(
	base: GenerationSettings,
	patch: JsonObject,
): GenerationSettings {
	if (isEmptyPatch(patch)) return base;
	return patched(base, patch) ?? base;
}

// The pending changes to send, which leave the settings as `applyPatch` shows
// them: none when it ignores them, as the server would refuse them.
export function applicablePatch(
	base: GenerationSettings | undefined,
	patch: JsonObject,
): JsonObject {
	if (base === undefined || patched(base, patch) !== undefined) return patch;
	return {};
}
