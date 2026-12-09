import {
	type GenerationSettings,
	type JsonValue,
	jsonEquals,
	type PresetSettings,
} from "@caw/core/settings";

export type SettingsDiffKind = "added" | "removed" | "changed";

export type SettingsDiffRow = {
	key: string;
	base: JsonValue | undefined;
	target: JsonValue | undefined;
	kind: SettingsDiffKind;
};

export type SettingsDiffOptions = {
	// Off when comparing with a preset, whose settings have no presetId.
	comparePresetId: boolean;
};

type Candidate = [
	key: string,
	base: JsonValue | undefined,
	target: JsonValue | undefined,
];

type JsonMap = Readonly<Record<string, JsonValue | undefined>>;

function mapCandidates(
	prefix: string,
	base: JsonMap | undefined,
	target: JsonMap | undefined,
): Candidate[] {
	const names = new Set([
		...Object.keys(base ?? {}),
		...Object.keys(target ?? {}),
	]);
	return [...names]
		.sort()
		.map((name) => [`${prefix}.${name}`, base?.[name], target?.[name]]);
}

// The rows where `target` differs from `base`, in display order; `system` is
// left out (it has its own diff).
export function settingsDiffRows(
	base: PresetSettings | GenerationSettings,
	target: GenerationSettings,
	options: SettingsDiffOptions,
): SettingsDiffRow[] {
	const presetId: Candidate[] = options.comparePresetId
		? [
				[
					"presetId",
					"presetId" in base ? base.presetId : undefined,
					target.presetId,
				],
			]
		: [];
	const candidates: Candidate[] = [
		["provider", base.provider, target.provider],
		["model", base.model, target.model],
		...presetId,
		...mapCandidates("params", base.params, target.params),
		...mapCandidates(
			"providerOptions",
			base.providerOptions,
			target.providerOptions,
		),
		...mapCandidates("extraBody", base.extraBody, target.extraBody),
		...mapCandidates("tools", base.tools, target.tools),
		["maxSteps", base.maxSteps, target.maxSteps],
	];
	return candidates
		.filter(([, baseValue, targetValue]) => !jsonEquals(baseValue, targetValue))
		.map(([key, baseValue, targetValue]) => ({
			key,
			base: baseValue,
			target: targetValue,
			kind:
				baseValue === undefined
					? "added"
					: targetValue === undefined
						? "removed"
						: "changed",
		}));
}

export function formatSettingsValue(value: JsonValue | undefined): string {
	return value === undefined ? "Unset" : JSON.stringify(value);
}
