import {
	type GenerationSettings,
	GenerationSettingsSchema,
	getPresetStatus,
	type Preset,
	presetToSettings,
	REASONING_LEVELS,
} from "@caw/shared";
import { describe, expect, it, vi } from "vitest";
import {
	editProviderOption,
	editProviderOptionsJson,
	providerOptionsView,
} from "./provider-options.ts";
import { settingsFromForm } from "./read-settings-form.ts";
import {
	fieldOf,
	providerOptionErrors,
	shownErrors,
	toolOptionErrors,
} from "./settings-fields.ts";
import {
	disableTool,
	enableTool,
	formFromSettings,
	isToolLocked,
	type SettingsForm,
	setPrefetch,
	setToolOptions,
} from "./settings-form.ts";
import {
	compactThresholdState,
	isCompactThresholdLow,
	paramState,
	reasoningChoices,
	type ToolInfo,
	toolRows,
} from "./settings-form-view.ts";
import { applyPatch, settingsPatch } from "./settings-patch.ts";
import {
	editOptionField,
	editOptionsJson,
	optionsDraft,
	toolOptionsView,
} from "./tool-options.ts";

const base: GenerationSettings = {
	provider: "openai",
	model: "gpt-x",
	presetId: "p1",
	system: "Be brief.",
	params: { temperature: 0.7, maxOutputTokens: 1000, stopSequences: ["END"] },
	providerOptions: { openai: { reasoningEffort: "low" } },
	extraBody: { foo: { bar: 1 } },
};

function edit(
	settings: GenerationSettings,
	change: (form: SettingsForm) => SettingsForm,
) {
	return settingsFromForm(change(formFromSettings(settings)));
}

function patchOf(change: (form: SettingsForm) => SettingsForm) {
	const result = edit(base, change);
	if (!result.ok) throw new Error(JSON.stringify(result.errors));
	return settingsPatch(base, result.settings);
}

function setParam(
	key: keyof SettingsForm["params"],
	value: string,
): (form: SettingsForm) => SettingsForm {
	return (form) => ({ ...form, params: { ...form.params, [key]: value } });
}

describe("formFromSettings", () => {
	it("shows unset values as empty text", () => {
		const form = formFromSettings({ provider: "p", model: "m" });
		expect(form.system).toBe("");
		expect(form.params.temperature).toBe("");
		expect(form.stopSequences).toBe("");
		expect(form.reasoning).toBe("");
		expect(providerOptionsView(form.providerOptions, undefined).json).toBe("");
		expect(form.extraBody).toBe("");
	});

	it("shows set values", () => {
		const form = formFromSettings(base);
		expect(form.params.temperature).toBe("0.7");
		expect(form.stopSequences).toBe('["END"]');
		expect(JSON.parse(form.extraBody)).toEqual({ foo: { bar: 1 } });
	});
});

describe("settingsFromForm and settingsPatch", () => {
	it("yields an empty patch for an untouched form", () => {
		expect(patchOf((form) => form)).toEqual({ ok: true, patch: {} });
	});

	it("keeps values that the form cannot tell apart from unset", () => {
		const settings: GenerationSettings = {
			provider: "p",
			model: "m",
			system: "",
			params: { stopSequences: [] },
			extraBody: {},
		};
		const result = edit(settings, (form) => form);
		if (!result.ok) throw new Error("invalid");
		expect(settingsPatch(settings, result.settings)).toEqual({
			ok: true,
			patch: {},
		});
	});

	it("sends null for a parameter returned to the provider default", () => {
		expect(patchOf(setParam("temperature", ""))).toEqual({
			ok: true,
			patch: { params: { temperature: null } },
		});
	});

	it("sends set values and removed members", () => {
		expect(
			patchOf((form) => ({
				...setParam("topK", "40")(form),
				system: "",
				model: " gpt-y ",
				extraBody: '{"foo": {"baz": true}}',
			})),
		).toEqual({
			ok: true,
			patch: {
				model: "gpt-y",
				system: null,
				params: { topK: 40 },
				extraBody: { foo: { bar: null, baz: true } },
			},
		});
	});

	it("sends a chosen reasoning level and null when it is unset again", () => {
		expect(patchOf((form) => ({ ...form, reasoning: "minimal" }))).toEqual({
			ok: true,
			patch: { params: { reasoning: "minimal" } },
		});
		const settings: GenerationSettings = {
			provider: "p",
			model: "m",
			params: { temperature: 0.2, reasoning: "high" },
		};
		expect(formFromSettings(settings).reasoning).toBe("high");
		const result = edit(settings, (form) => ({ ...form, reasoning: "" }));
		if (!result.ok) throw new Error("invalid");
		expect(settingsPatch(settings, result.settings)).toEqual({
			ok: true,
			patch: { params: { reasoning: null } },
		});
	});

	it("replaces stop sequences whole", () => {
		expect(
			patchOf((form) => ({ ...form, stopSequences: '["A", "B"]' })),
		).toEqual({ ok: true, patch: { params: { stopSequences: ["A", "B"] } } });
	});

	it("rejects invalid JSON", () => {
		const result = edit(base, (form) => ({
			...form,
			providerOptions: editProviderOptionsJson(
				providerOptionsView(form.providerOptions, undefined),
				"{",
			),
			extraBody: "[1",
		}));
		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.errors.providerOptions).toMatch(/^Invalid JSON/);
		expect(result.errors.extraBody).toMatch(/^Invalid JSON/);
	});

	it("rejects values that do not fit the schema", () => {
		const result = edit(base, (form) => ({
			...setParam("topK", "1.5")(setParam("temperature", "warm")(form)),
			model: "",
			stopSequences: "[1]",
			extraBody: "[]",
		}));
		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.errors).toEqual({
			temperature: "Enter a number",
			topK: expect.any(String),
			model: "Required",
			stopSequences: "Enter a JSON array of strings",
			extraBody: expect.any(String),
		});
	});

	it("tells of an empty required field only after a try to submit", () => {
		const errors = { model: "Required", temperature: "Enter a number" };
		expect(shownErrors(errors, false)).toEqual({
			temperature: "Enter a number",
		});
		expect(shownErrors(errors, true)).toEqual(errors);
	});

	it.each([
		["a parameter", { params: { unknown: 1 } }, /^params: .*unknown/],
		["a setting", { unknown: 1 }, /^Unrecognized key.*unknown/],
	])("reports an error about %s without a field", (_, members, message) => {
		// The form writes no such member, so the schema's answer is replaced.
		const failure = GenerationSettingsSchema.safeParse({
			provider: "p",
			model: "m",
			...members,
		});
		const safeParse = vi
			.spyOn(GenerationSettingsSchema, "safeParse")
			.mockReturnValueOnce(failure);
		const result = edit(base, (form) => form);
		safeParse.mockRestore();
		expect(result).toEqual({
			ok: false,
			errors: { extraBody: expect.stringMatching(message) },
		});
	});

	it("reports a null object member that a patch cannot carry", () => {
		const result = edit(base, (form) => ({
			...form,
			extraBody: '{"foo": {"bar": 1}, "stream": null}',
		}));
		if (!result.ok) throw new Error("invalid");
		expect(settingsPatch(base, result.settings)).toEqual({
			ok: false,
			errors: { extraBody: expect.stringContaining("extraBody.stream") },
		});
	});
});

describe("providerOptions", () => {
	const spec = {
		namespace: "openai",
		schema: {
			type: "object",
			properties: {
				effort: { type: "integer" },
				verbosity: { type: "string", enum: ["low", "high"] },
			},
		},
	};
	const settings: GenerationSettings = {
		provider: "p",
		model: "m",
		providerOptions: { openai: { verbosity: "low", user: "me" } },
	};
	const setOption = (key: string, text: string) => (form: SettingsForm) => ({
		...form,
		providerOptions: editProviderOption(
			providerOptionsView(form.providerOptions, spec),
			key,
			text,
		),
	});
	const patchFrom = (
		original: GenerationSettings,
		change: (form: SettingsForm) => SettingsForm,
	) => {
		const result = edit(original, change);
		if (!result.ok) throw new Error(JSON.stringify(result.errors));
		return settingsPatch(original, result.settings);
	};

	it("sends only the options edited in the fields", () => {
		expect(patchFrom(settings, setOption("verbosity", "high"))).toEqual({
			ok: true,
			patch: { providerOptions: { openai: { verbosity: "high" } } },
		});
		expect(patchFrom(settings, setOption("verbosity", ""))).toEqual({
			ok: true,
			patch: { providerOptions: { openai: { verbosity: null } } },
		});
	});

	it("gives no change when an edit is undone", () => {
		expect(
			patchFrom(settings, (form) =>
				setOption("verbosity", "low")(setOption("verbosity", "")(form)),
			),
		).toEqual({ ok: true, patch: {} });
	});

	it("removes them when the last option is unset", () => {
		const only: GenerationSettings = {
			...settings,
			providerOptions: { openai: { verbosity: "low" } },
		};
		expect(edit(only, setOption("verbosity", ""))).toEqual({
			ok: true,
			settings: { provider: "p", model: "m" },
		});
	});

	it("reports the errors on the fields and on the JSON text", () => {
		const result = edit(settings, (form) => {
			const edited = setOption("effort", "much")(form);
			return {
				...edited,
				providerOptions: editProviderOptionsJson(
					providerOptionsView(edited.providerOptions, spec),
					'{"openai": 1}',
				),
			};
		});
		if (result.ok) throw new Error("valid");
		expect(result.errors).toEqual({
			"providerOptions.effort": "Enter a number",
			providerOptions: expect.any(String),
		});
		expect(providerOptionErrors(result.errors)).toEqual({
			options: result.errors.providerOptions,
			fields: { effort: "Enter a number" },
		});
	});
});

describe("paramState", () => {
	const form = formFromSettings({
		provider: "p",
		model: "m",
		params: { topK: 5, stopSequences: [], reasoning: "low" },
	});

	it("shows every parameter when the provider does not tell what it takes", () => {
		expect(paramState(form, "temperature", undefined)).toBe("sent");
		expect(paramState(form, "stopSequences", undefined)).toBe("sent");
	});

	it("shows parameters that are not sent only while they are set", () => {
		const supported = ["reasoning", "seed"] as const;
		expect(paramState(form, "reasoning", supported)).toBe("sent");
		expect(paramState(form, "seed", supported)).toBe("sent");
		expect(paramState(form, "temperature", supported)).toBe("hidden");
		expect(paramState(form, "topK", supported)).toBe("unsent");
		expect(paramState(form, "stopSequences", supported)).toBe("unsent");
		expect(paramState(form, "reasoning", [])).toBe("unsent");
		expect(
			paramState({ ...form, stopSequences: " " }, "stopSequences", supported),
		).toBe("hidden");
	});
});

describe("compactThreshold", () => {
	const withThreshold: GenerationSettings = { ...base, compactThreshold: 5000 };

	it("is kept when other fields are edited", () => {
		const form = formFromSettings(withThreshold);
		expect(form.compactThreshold).toBe("5000");
		expect(settingsFromForm(form)).toEqual({
			ok: true,
			settings: withThreshold,
		});
		expect(edit(withThreshold, (form) => ({ ...form, system: "Hi" }))).toEqual({
			ok: true,
			settings: { ...withThreshold, system: "Hi" },
		});
	});

	it("is set, and removed when it is cleared", () => {
		expect(formFromSettings(base).compactThreshold).toBe("");
		const set = edit(base, (form) => ({ ...form, compactThreshold: "5000" }));
		expect(set).toEqual({ ok: true, settings: withThreshold });
		const cleared = edit(withThreshold, (form) => ({
			...form,
			compactThreshold: "",
		}));
		expect(cleared).toEqual({ ok: true, settings: base });
		if (!set.ok || !cleared.ok) throw new Error("invalid");
		expect(settingsPatch(base, set.settings)).toEqual({
			ok: true,
			patch: { compactThreshold: 5000 },
		});
		expect(settingsPatch(withThreshold, cleared.settings)).toEqual({
			ok: true,
			patch: { compactThreshold: null },
		});
	});

	it.each(["0", "-5", "1.5", "many"])("takes no %s", (compactThreshold) => {
		expect(edit(base, (form) => ({ ...form, compactThreshold }))).toEqual({
			ok: false,
			errors: { compactThreshold: expect.any(String) },
		});
	});

	it("is shown for a provider without it only while it is set", () => {
		const set = formFromSettings(withThreshold);
		const unset = formFromSettings(base);
		expect(compactThresholdState(unset, { supportsCompaction: true })).toBe(
			"sent",
		);
		expect(compactThresholdState(unset, {})).toBe("hidden");
		expect(compactThresholdState(set, {})).toBe("unsent");
		// Not known yet.
		expect(compactThresholdState(unset, undefined)).toBe("sent");
		expect(compactThresholdState(set, undefined)).toBe("sent");
	});

	it("is low below 20,000", () => {
		expect(isCompactThresholdLow("1")).toBe(true);
		expect(isCompactThresholdLow("19999")).toBe(true);
		expect(isCompactThresholdLow("20000")).toBe(false);
	});

	it.each(["", " ", "0", "-5", "1.5", "many"])("is not low with %j", (text) => {
		expect(isCompactThresholdLow(text)).toBe(false);
	});
});

describe("elideToolResultsThreshold", () => {
	const withThreshold: GenerationSettings = {
		...base,
		elideToolResultsThreshold: 90_000,
	};

	it("is kept when other fields are edited", () => {
		expect(formFromSettings(withThreshold).elideToolResultsThreshold).toBe(
			"90000",
		);
		expect(edit(withThreshold, (form) => ({ ...form, system: "Hi" }))).toEqual({
			ok: true,
			settings: { ...withThreshold, system: "Hi" },
		});
	});

	it("is set, and removed when it is cleared", () => {
		expect(formFromSettings(base).elideToolResultsThreshold).toBe("");
		const set = edit(base, (form) => ({
			...form,
			elideToolResultsThreshold: "90000",
		}));
		expect(set).toEqual({ ok: true, settings: withThreshold });
		const cleared = edit(withThreshold, (form) => ({
			...form,
			elideToolResultsThreshold: "",
		}));
		expect(cleared).toEqual({ ok: true, settings: base });
		if (!set.ok || !cleared.ok) throw new Error("invalid");
		expect(settingsPatch(base, set.settings)).toEqual({
			ok: true,
			patch: { elideToolResultsThreshold: 90_000 },
		});
		expect(settingsPatch(withThreshold, cleared.settings)).toEqual({
			ok: true,
			patch: { elideToolResultsThreshold: null },
		});
	});

	it.each(["0", "-5", "1.5", "many"])(
		"takes no %s",
		(elideToolResultsThreshold) => {
			expect(
				edit(base, (form) => ({ ...form, elideToolResultsThreshold })),
			).toEqual({
				ok: false,
				errors: { elideToolResultsThreshold: expect.any(String) },
			});
		},
	);
});

describe("reasoningChoices", () => {
	const values = (...args: Parameters<typeof reasoningChoices>) =>
		reasoningChoices(...args).options.map(({ value }) => value);

	it("offers every level when the model does not tell", () => {
		expect(values("max", undefined)).toEqual(REASONING_LEVELS);
		expect(reasoningChoices("max", undefined).unlisted).toBe(false);
	});

	it("offers the model's levels and the provider's default", () => {
		const levels = ["none", "low", "high"] as const;
		expect(values("", levels)).toEqual([
			"provider-default",
			"none",
			"low",
			"high",
		]);
		for (const current of ["", "provider-default", "low"] as const) {
			expect(reasoningChoices(current, levels).unlisted).toBe(false);
		}
	});

	it("keeps a current level the model does not list", () => {
		expect(values("medium", ["low", "high"])).toEqual([
			"provider-default",
			"low",
			"medium",
			"high",
		]);
		expect(reasoningChoices("medium", ["low", "high"]).unlisted).toBe(true);
	});
});

describe("tools and maxSteps", () => {
	const withTools: GenerationSettings = {
		...base,
		tools: { web_fetch: { maxChars: 1000 }, other: {} },
		maxSteps: 4,
	};

	function toolPatch(
		settings: GenerationSettings,
		change: (form: SettingsForm) => SettingsForm,
	) {
		const result = edit(settings, change);
		if (!result.ok) throw new Error(JSON.stringify(result.errors));
		return settingsPatch(settings, result.settings);
	}

	it("keeps them through an untouched form", () => {
		const form = formFromSettings(withTools);
		expect(form.tools).toEqual([
			{ name: "web_fetch", options: optionsDraft({ maxChars: 1000 }) },
			{ name: "other", options: optionsDraft({}) },
		]);
		expect(form.maxSteps).toBe("4");
		const result = settingsFromForm(form);
		expect(result).toEqual({ ok: true, settings: withTools });
		if (!result.ok) throw new Error("invalid");
		expect(settingsPatch(withTools, result.settings)).toEqual({
			ok: true,
			patch: {},
		});
	});

	it("keeps them when other fields are edited", () => {
		const result = edit(withTools, (form) => ({ ...form, system: "Hi" }));
		expect(result).toEqual({
			ok: true,
			settings: { ...withTools, system: "Hi" },
		});
	});

	it("shows them as unset when there are none", () => {
		const form = formFromSettings(base);
		expect(form.tools).toEqual([]);
		expect(form.maxSteps).toBe("");
		expect(settingsFromForm(form)).toEqual({ ok: true, settings: base });
	});

	it("turns a tool on with empty options", () => {
		expect(toolPatch(base, (form) => enableTool(form, "web_fetch"))).toEqual({
			ok: true,
			patch: { tools: { web_fetch: {} } },
		});
		expect(
			toolPatch(withTools, (form) => enableTool(form, "web_fetch")),
		).toEqual({ ok: true, patch: {} });
	});

	it("turns a tool off with null for its key", () => {
		expect(
			toolPatch(withTools, (form) => disableTool(form, "web_fetch")),
		).toEqual({ ok: true, patch: { tools: { web_fetch: null } } });
	});

	it("removes the tools when the last one is turned off", () => {
		const settings: GenerationSettings = { ...base, tools: { web_fetch: {} } };
		const result = edit(settings, (form) => disableTool(form, "web_fetch"));
		expect(result).toEqual({ ok: true, settings: base });
		expect(
			toolPatch(settings, (form) => disableTool(form, "web_fetch")),
		).toEqual({ ok: true, patch: { tools: null } });
	});

	it("sends edited options as a patch of the tool's options", () => {
		expect(
			toolPatch(withTools, (form) =>
				setToolOptions(
					setToolOptions(
						form,
						"web_fetch",
						editOptionsJson('{"maxChars": 50}'),
					),
					"other",
					editOptionsJson(' {"a": 1} '),
				),
			),
		).toEqual({
			ok: true,
			patch: { tools: { web_fetch: { maxChars: 50 }, other: { a: 1 } } },
		});
		expect(
			toolPatch(withTools, (form) =>
				setToolOptions(form, "web_fetch", editOptionsJson("")),
			),
		).toEqual({
			ok: true,
			patch: { tools: { web_fetch: { maxChars: null } } },
		});
	});

	it("sends maxSteps and null when it is cleared", () => {
		expect(toolPatch(base, (form) => ({ ...form, maxSteps: "3" }))).toEqual({
			ok: true,
			patch: { maxSteps: 3 },
		});
		expect(toolPatch(withTools, (form) => ({ ...form, maxSteps: "" }))).toEqual(
			{ ok: true, patch: { maxSteps: null } },
		);
	});

	it("reports invalid options on the tool and an invalid maxSteps", () => {
		expect(
			edit(withTools, (form) => ({
				...setToolOptions(
					setToolOptions(form, "web_fetch", editOptionsJson("{")),
					"other",
					editOptionsJson("true"),
				),
				maxSteps: "0",
			})),
		).toEqual({
			ok: false,
			errors: {
				"tools.web_fetch": expect.stringMatching(/^Invalid JSON/),
				"tools.other": expect.any(String),
				maxSteps: expect.any(String),
			},
		});
		expect(edit(base, (form) => ({ ...form, maxSteps: "1.5" }))).toEqual({
			ok: false,
			errors: { maxSteps: expect.any(String) },
		});
	});

	it("reports a null option that a patch cannot carry on the tool", () => {
		const result = edit(withTools, (form) =>
			setToolOptions(form, "other", editOptionsJson('{"a": null}')),
		);
		if (!result.ok) throw new Error("invalid");
		expect(settingsPatch(withTools, result.settings)).toEqual({
			ok: false,
			errors: { "tools.other.a": expect.stringContaining("tools.other.a") },
		});
	});

	describe("as fields", () => {
		const schema = {
			type: "object",
			properties: {
				maxChars: { type: "integer", default: 100 },
				label: { type: "string" },
			},
		};
		const fieldsOf = (form: SettingsForm, name: string) => {
			const tool = form.tools.find((t) => t.name === name);
			if (tool === undefined) throw new Error("no tool");
			const view = toolOptionsView(tool.options, schema);
			if (view.kind !== "fields") throw new Error("not fields");
			return view;
		};
		const setField =
			(name: string, key: string, text: string) => (form: SettingsForm) =>
				setToolOptions(
					form,
					name,
					editOptionField(fieldsOf(form, name), key, text),
				);

		it("puts only the set fields in the options", () => {
			expect(toolPatch(withTools, setField("web_fetch", "label", "x"))).toEqual(
				{
					ok: true,
					patch: { tools: { web_fetch: { label: "x" } } },
				},
			);
			expect(
				toolPatch(withTools, (form) =>
					setField("other", "maxChars", " 20 ")(form),
				),
			).toEqual({ ok: true, patch: { tools: { other: { maxChars: 20 } } } });
		});

		it("removes an option whose field is emptied", () => {
			expect(
				toolPatch(withTools, setField("web_fetch", "maxChars", "")),
			).toEqual({
				ok: true,
				patch: { tools: { web_fetch: { maxChars: null } } },
			});
		});

		it("reports a field that is not a number on the field", () => {
			expect(edit(withTools, setField("web_fetch", "maxChars", "ten"))).toEqual(
				{
					ok: false,
					errors: { "tools.web_fetch.maxChars": "Enter a number" },
				},
			);
		});
	});
});

describe("prefetchUrls", () => {
	const prefetch: GenerationSettings = {
		...base,
		tools: { web_fetch: {} },
		prefetchUrls: { onError: "fail", maxUrls: 2 },
	};

	it("round-trips through an untouched form", () => {
		const form = formFromSettings(prefetch);
		expect(form.prefetch).toBe("fail");
		expect(form.prefetchMaxUrls).toBe("2");
		expect(settingsFromForm(form)).toEqual({ ok: true, settings: prefetch });
		expect(settingsFromForm(formFromSettings(base))).toEqual({
			ok: true,
			settings: base,
		});
	});

	it("keeps it when other fields are edited", () => {
		const result = edit(prefetch, (form) => ({ ...form, system: "Hi" }));
		expect(result).toEqual({
			ok: true,
			settings: { ...prefetch, system: "Hi" },
		});
	});

	it("sets it, enabling web_fetch", () => {
		expect(patchOf((form) => setPrefetch(form, "continue"))).toEqual({
			ok: true,
			patch: {
				prefetchUrls: { onError: "continue" },
				tools: { web_fetch: {} },
			},
		});
		expect(
			patchOf((form) => ({
				...setPrefetch(form, "fail"),
				prefetchMaxUrls: " 5 ",
			})),
		).toEqual({
			ok: true,
			patch: {
				prefetchUrls: { onError: "fail", maxUrls: 5 },
				tools: { web_fetch: {} },
			},
		});
	});

	it("changes and clears it, leaving web_fetch enabled", () => {
		const change = (change: (form: SettingsForm) => SettingsForm) => {
			const result = edit(prefetch, change);
			if (!result.ok) throw new Error(JSON.stringify(result.errors));
			return settingsPatch(prefetch, result.settings);
		};
		expect(change((form) => setPrefetch(form, "continue"))).toEqual({
			ok: true,
			patch: { prefetchUrls: { onError: "continue" } },
		});
		expect(change((form) => ({ ...form, prefetchMaxUrls: "" }))).toEqual({
			ok: true,
			patch: { prefetchUrls: { maxUrls: null } },
		});
		expect(change((form) => setPrefetch(form, "off"))).toEqual({
			ok: true,
			patch: { prefetchUrls: null },
		});
	});

	it("rejects an invalid maxUrls", () => {
		for (const text of ["0", "-1", "1.5", "x"]) {
			const result = edit(base, (form) => ({
				...setPrefetch(form, "fail"),
				prefetchMaxUrls: text,
			}));
			expect(result).toEqual({
				ok: false,
				errors: { prefetchMaxUrls: "Enter a positive whole number" },
			});
		}
	});

	it("shows web_fetch as enabled when the settings do not list it", () => {
		const settings: GenerationSettings = {
			...base,
			prefetchUrls: { onError: "continue" },
		};
		const form = formFromSettings(settings);
		expect(form.tools).toEqual([
			{ name: "web_fetch", options: optionsDraft() },
		]);
		expect(settingsFromForm(form)).toEqual({
			ok: true,
			settings: { ...settings, tools: { web_fetch: {} } },
		});
	});

	it("does not turn off the tool the prefetch uses", () => {
		const form = formFromSettings(prefetch);
		expect(disableTool(form, "web_fetch")).toBe(form);
		expect(isToolLocked(form, "web_fetch")).toBe(true);
		expect(isToolLocked(setPrefetch(form, "off"), "web_fetch")).toBe(false);
	});

	it("binds the maxUrls path to its field", () => {
		expect(fieldOf(["prefetchUrls", "maxUrls"])).toBe("prefetchMaxUrls");
		expect(fieldOf(["prefetchUrls"])).toBe("prefetchUrls");
	});
});

describe("tool option fields", () => {
	it("binds a settings path below a tool's option to the option", () => {
		expect(fieldOf(["tools", "web_fetch"])).toBe("tools.web_fetch");
		expect(fieldOf(["tools", "web_fetch", "maxChars"])).toBe(
			"tools.web_fetch.maxChars",
		);
		expect(fieldOf(["tools", "web_fetch", "list", 0])).toBe(
			"tools.web_fetch.list",
		);
	});

	it("gathers the errors of one tool's options", () => {
		expect(
			toolOptionErrors(
				{
					"tools.a": "whole",
					"tools.a.x": "bad x",
					"tools.ab.y": "other tool",
					maxSteps: "steps",
				},
				"a",
			),
		).toEqual({ options: "whole", fields: { x: "bad x" } });
		expect(toolOptionErrors({}, "a")).toEqual({ fields: {} });
	});
});

describe("toolRows", () => {
	const schema = { type: "object", properties: {} };
	const available: ToolInfo[] = [
		{
			name: "web_fetch",
			description: "Fetch a page",
			optionsSchema: schema,
			defaults: { maxChars: 10 },
		},
		{
			name: "search",
			description: "Search",
			optionsSchema: schema,
			defaults: {},
			providerTypes: ["openai"],
		},
	];

	it("lists the available tools, then enabled tools that are gone", () => {
		expect(
			toolRows(available, [
				{ name: "gone", options: optionsDraft({ x: 1 }) },
				{ name: "web_fetch", options: editOptionsJson("{}") },
			]),
		).toEqual([
			{
				name: "web_fetch",
				description: "Fetch a page",
				optionsSchema: schema,
				defaults: { maxChars: 10 },
				providerTypes: undefined,
				enabled: true,
				options: editOptionsJson("{}"),
			},
			{
				name: "search",
				description: "Search",
				optionsSchema: schema,
				defaults: {},
				providerTypes: ["openai"],
				enabled: false,
				options: optionsDraft(),
			},
			{
				name: "gone",
				description: undefined,
				optionsSchema: undefined,
				defaults: undefined,
				providerTypes: undefined,
				enabled: true,
				options: optionsDraft({ x: 1 }),
			},
		]);
	});

	it("lets a tool that is gone be turned off", () => {
		const settings: GenerationSettings = {
			...base,
			tools: { gone: {}, web_fetch: {} },
		};
		const result = edit(settings, (form) => disableTool(form, "gone"));
		if (!result.ok) throw new Error("invalid");
		expect(settingsPatch(settings, result.settings)).toEqual({
			ok: true,
			patch: { tools: { gone: null } },
		});
		const form = disableTool(formFromSettings(settings), "gone");
		expect(toolRows(available, form.tools).map((row) => row.name)).toEqual([
			"web_fetch",
			"search",
		]);
	});
});
describe("choosing a preset in the form", () => {
	const presetA: Preset = {
		id: "a",
		name: "A",
		settings: {
			provider: "openai",
			model: "gpt-x",
			system: "",
			params: { temperature: 0.2 },
		},
	};
	const presetB: Preset = {
		id: "b",
		name: "B",
		settings: { provider: "openai", model: "gpt-y" },
	};

	it("yields exactly the preset's settings", () => {
		const draft = formFromSettings(presetToSettings(presetA));
		// What the editor does when a preset is chosen.
		const chosen = { ...draft, ...formFromSettings(presetToSettings(presetB)) };
		const result = settingsFromForm(chosen);
		if (!result.ok) throw new Error("invalid");
		expect(result.settings).toEqual(presetToSettings(presetB));
		expect(getPresetStatus(result.settings, [presetA, presetB]).kind).toBe(
			"unmodified",
		);
		expect(settingsPatch(presetToSettings(presetA), result.settings)).toEqual({
			ok: true,
			patch: { model: "gpt-y", presetId: "b", system: null, params: null },
		});
	});
});

describe("clearing every parameter", () => {
	it("removes the parameters instead of leaving them empty", () => {
		const settings: GenerationSettings = {
			provider: "p",
			model: "m",
			params: { temperature: 0.2 },
		};
		const result = edit(settings, setParam("temperature", ""));
		if (!result.ok) throw new Error("invalid");
		expect(result.settings.params).toBeUndefined();
		const reasoningOnly = edit(
			{ provider: "p", model: "m", params: { reasoning: "low" } },
			(form) => ({ ...form, reasoning: "" }),
		);
		expect(reasoningOnly).toEqual({
			ok: true,
			settings: { provider: "p", model: "m" },
		});
		expect(settingsPatch(settings, result.settings)).toEqual({
			ok: true,
			patch: { params: null },
		});
	});
});

describe("applyPatch", () => {
	it("applies pending changes and ignores invalid ones", () => {
		expect(applyPatch(base, { model: "other" }).model).toBe("other");
		expect(applyPatch(base, { model: null })).toBe(base);
	});
});
