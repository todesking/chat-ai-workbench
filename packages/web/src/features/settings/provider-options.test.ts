import type { JsonObject } from "@caw/shared";
import { describe, expect, it } from "vitest";
import {
	editProviderOption,
	editProviderOptionsJson,
	type OptionsSpec,
	optionsSpec,
	type ProviderOptions,
	type ProviderOptionsDraft,
	providerOptionsDraft,
	providerOptionsView,
	readProviderOptions,
} from "./provider-options.ts";

const chatgpt: OptionsSpec = {
	namespace: "openai",
	schema: {
		type: "object",
		properties: {
			verbosity: { type: "string", enum: ["low", "high"] },
			effort: { type: "integer" },
			label: { type: "string" },
			store: { type: "boolean" },
		},
	},
};

const claude: OptionsSpec = {
	namespace: "anthropic",
	schema: {
		type: "object",
		properties: { speed: { type: "string", enum: ["fast"] } },
	},
};

// Shows the draft for a provider and edits it as the editor does.
function setOption(
	draft: ProviderOptionsDraft,
	spec: OptionsSpec | undefined,
	key: string,
	text: string,
) {
	return editProviderOption(providerOptionsView(draft, spec), key, text);
}

function setJson(
	draft: ProviderOptionsDraft,
	spec: OptionsSpec | undefined,
	json: string,
) {
	return editProviderOptionsJson(providerOptionsView(draft, spec), json);
}

// What is shown: the texts of the fields that are set, and the JSON parsed.
function shown(draft: ProviderOptionsDraft, spec: OptionsSpec | undefined) {
	const view = providerOptionsView(draft, spec);
	return {
		set: Object.fromEntries(
			Object.entries(view.values).filter(([, text]) => text !== ""),
		),
		json: view.json === "" ? "" : JSON.parse(view.json),
	};
}

function read(draft: ProviderOptionsDraft): ProviderOptions | undefined {
	const result = readProviderOptions(draft);
	if (!result.ok) throw new Error(JSON.stringify(result.errors));
	return result.value;
}

function errorsOf(draft: ProviderOptionsDraft) {
	const result = readProviderOptions(draft);
	if (result.ok) throw new Error("valid");
	return result.errors;
}

describe("optionsSpec", () => {
	it("takes the schema when it is an object", () => {
		expect(optionsSpec(chatgpt)).toEqual(chatgpt);
		expect(optionsSpec(undefined)).toBeUndefined();
		expect(optionsSpec({ namespace: "x", schema: 1 })).toBeUndefined();
	});
});

describe("providerOptionsView", () => {
	it("shows in the JSON text what the fields do not hold", () => {
		const draft = providerOptionsDraft({
			anthropic: { speed: "fast" },
			openai: { verbosity: "low", effort: 3, store: false, user: "me" },
		});
		expect(shown(draft, chatgpt)).toEqual({
			set: { verbosity: "low", effort: "3", store: "false" },
			json: { anthropic: { speed: "fast" }, openai: { user: "me" } },
		});
		expect(shown(draft, claude)).toEqual({
			set: { speed: "fast" },
			json: {
				openai: { verbosity: "low", effort: 3, store: false, user: "me" },
			},
		});
	});

	it("leaves out what the fields have emptied", () => {
		expect(
			shown(
				providerOptionsDraft({ openai: { verbosity: "low" }, other: {} }),
				chatgpt,
			),
		).toEqual({ set: { verbosity: "low" }, json: { other: {} } });
		expect(
			shown(providerOptionsDraft({ openai: { verbosity: "low" } }), chatgpt),
		).toEqual({ set: { verbosity: "low" }, json: "" });
	});

	it("keeps values the fields cannot show in the JSON text", () => {
		const unfit: JsonObject = {
			verbosity: "medium",
			effort: 1.5,
			label: "",
			store: "true",
		};
		const draft = providerOptionsDraft({ openai: unfit });
		expect(shown(draft, chatgpt)).toEqual({ set: {}, json: { openai: unfit } });
		expect(
			shown(
				providerOptionsDraft({ openai: { verbosity: null, effort: "3" } }),
				chatgpt,
			),
		).toEqual({ set: {}, json: { openai: { verbosity: null, effort: "3" } } });
	});

	it("shows everything as JSON without fields", () => {
		const value = { openai: { verbosity: "low" } };
		const draft = providerOptionsDraft(value);
		expect(shown(draft, undefined)).toEqual({ set: {}, json: value });
		const nested = {
			namespace: "openai",
			schema: { type: "object", properties: { a: { type: "array" } } },
		};
		expect(providerOptionsView(draft, nested).fields).toEqual([]);
		expect(shown(draft, nested)).toEqual({ set: {}, json: value });
		expect(shown(providerOptionsDraft(undefined), chatgpt)).toEqual({
			set: {},
			json: "",
		});
	});
});

describe("readProviderOptions", () => {
	it("gives an untouched value as it is", () => {
		const values: (ProviderOptions | undefined)[] = [
			undefined,
			{},
			{ openai: {} },
			{ openai: { verbosity: "low", x: null } },
		];
		for (const value of values) {
			expect(read(providerOptionsDraft(value))).toBe(value);
		}
	});

	it("sets and unsets options, keeping the rest", () => {
		const rest = { openai: { user: "me" }, other: { a: [1] } };
		const set = setOption(
			setOption(providerOptionsDraft(rest), chatgpt, "verbosity", "high"),
			chatgpt,
			"effort",
			" 4 ",
		);
		expect(read(set)).toEqual({
			openai: { user: "me", verbosity: "high", effort: 4 },
			other: { a: [1] },
		});
		const unset = setOption(
			setOption(set, chatgpt, "verbosity", ""),
			chatgpt,
			"effort",
			"",
		);
		expect(read(unset)).toEqual(rest);
	});

	it("removes the namespace and the whole once they are empty", () => {
		const unset = (value: ProviderOptions) =>
			read(setOption(providerOptionsDraft(value), chatgpt, "verbosity", ""));
		expect(unset({ openai: { verbosity: "low" } })).toBeUndefined();
		expect(unset({ openai: { verbosity: "low" }, other: { a: 1 } })).toEqual({
			other: { a: 1 },
		});
	});

	it("takes an option set in the JSON text only", () => {
		const draft = setJson(
			providerOptionsDraft(undefined),
			chatgpt,
			'{"openai": {"verbosity": "low"}}',
		);
		expect(read(draft)).toEqual({ openai: { verbosity: "low" } });
		// It is not moved to the field while the text is edited.
		expect(shown(draft, chatgpt)).toEqual({
			set: {},
			json: { openai: { verbosity: "low" } },
		});
	});

	it("rejects an option set in both", () => {
		const draft = setOption(
			providerOptionsDraft({ openai: { verbosity: "medium" } }),
			chatgpt,
			"verbosity",
			"low",
		);
		expect(errorsOf(draft)).toEqual({
			options: "Set both here and in the fields above: verbosity",
			fields: {},
		});
		expect(read(setJson(draft, chatgpt, ""))).toEqual({
			openai: { verbosity: "low" },
		});
		expect(read(setOption(draft, chatgpt, "verbosity", ""))).toEqual({
			openai: { verbosity: "medium" },
		});
	});

	it("rejects invalid texts", () => {
		const draft = setOption(
			providerOptionsDraft(undefined),
			chatgpt,
			"effort",
			"x",
		);
		expect(errorsOf(draft)).toEqual({ fields: { effort: "Enter a number" } });
		expect(errorsOf(setJson(draft, chatgpt, "{"))).toEqual({
			options: expect.stringMatching(/^Invalid JSON/),
			fields: { effort: "Enter a number" },
		});
		for (const json of ["[]", "null", '{"openai": 1}']) {
			expect(
				errorsOf(setJson(providerOptionsDraft(undefined), chatgpt, json)),
			).toEqual({ options: expect.any(String), fields: {} });
		}
	});
});

describe("changing the provider", () => {
	const edited = setOption(
		providerOptionsDraft({ anthropic: { speed: "fast" }, openai: { x: 1 } }),
		chatgpt,
		"verbosity",
		"low",
	);

	it("divides the edited options anew", () => {
		expect(shown(edited, claude)).toEqual({
			set: { speed: "fast" },
			json: { openai: { x: 1, verbosity: "low" } },
		});
		expect(shown(edited, undefined)).toEqual({
			set: {},
			json: {
				anthropic: { speed: "fast" },
				openai: { x: 1, verbosity: "low" },
			},
		});
		const back = setOption(edited, claude, "speed", "");
		expect(shown(back, chatgpt)).toEqual({
			set: { verbosity: "low" },
			json: { openai: { x: 1 } },
		});
		expect(read(back)).toEqual({ openai: { x: 1, verbosity: "low" } });
	});

	it("moves options typed as JSON to the new provider's fields", () => {
		const typed = setJson(
			providerOptionsDraft(undefined),
			undefined,
			'{"openai": {"verbosity": "high"}}',
		);
		expect(shown(typed, chatgpt)).toEqual({
			set: { verbosity: "high" },
			json: "",
		});
	});

	it("keeps the fields and the text while the text is invalid", () => {
		const broken = setJson(edited, chatgpt, '{"openai": {"x": 1}');
		for (const spec of [claude, undefined]) {
			const view = providerOptionsView(broken, spec);
			expect(view).toMatchObject({
				stale: true,
				values: { verbosity: "low" },
				json: '{"openai": {"x": 1}',
			});
			expect(view.fields.map(({ key }) => key)).toContain("verbosity");
			const still = setJson(broken, spec, '{"openai": {"x": 2}');
			expect(errorsOf(still).options).toMatch(/^Invalid JSON/);
			const fixed = setJson(still, spec, '{"openai": {"x": 2}}');
			expect(providerOptionsView(fixed, spec).stale).toBe(false);
			expect(shown(fixed, spec)).toEqual({
				set: {},
				json: { openai: { x: 2, verbosity: "low" } },
			});
		}
		expect(providerOptionsView(broken, chatgpt).stale).toBe(false);
	});

	it("shows the new fields next to invalid text when no field is set", () => {
		const broken = setJson(providerOptionsDraft(undefined), chatgpt, "{");
		expect(providerOptionsView(broken, claude)).toMatchObject({
			spec: claude,
			json: "{",
			stale: false,
		});
		const both = setOption(broken, claude, "speed", "fast");
		expect(read(setJson(both, claude, ""))).toEqual({
			anthropic: { speed: "fast" },
		});
	});
});
