import type { JsonObject, JsonValue } from "@caw/shared";
import { describe, expect, it } from "vitest";
import {
	combinedOptionErrors,
	compareWithSaved,
	editOptionField,
	editOptionsJson,
	type OptionField,
	optionDefault,
	optionFields,
	optionHint,
	optionIssueErrors,
	optionRange,
	optionsDraft,
	readToolOptions,
	type ToolOptionsDraft,
	toolOptionsView,
} from "./tool-options.ts";

const schema: JsonObject = {
	type: "object",
	properties: {
		maxChars: {
			type: "integer",
			default: 100,
			description: "Upper limit, in characters",
			exclusiveMinimum: 0,
			maximum: 9007199254740991,
		},
		ratio: { type: "number", minimum: 0, maximum: 1 },
		region: { type: "string", pattern: "^[A-Za-z]{2}$" },
		mode: { type: "string", enum: ["fast", "slow"] },
		safe: { type: "boolean" },
	},
	additionalProperties: false,
};

function field(key: string): OptionField {
	const found = optionFields(schema)?.find((f) => f.key === key);
	if (found === undefined) throw new Error(`no field ${key}`);
	return found;
}

function fieldsView(value: JsonObject = {}) {
	const view = toolOptionsView(optionsDraft(value), schema);
	if (view.kind !== "fields") throw new Error("not fields");
	return view;
}

describe("optionFields", () => {
	it("lists a field per property with its type, choices and hints", () => {
		expect(optionFields(schema)).toEqual([
			{
				key: "maxChars",
				type: "integer",
				choices: undefined,
				description: "Upper limit, in characters",
				default: 100,
				minimum: undefined,
				exclusiveMinimum: 0,
				maximum: 9007199254740991,
				exclusiveMaximum: undefined,
			},
			expect.objectContaining({ key: "ratio", type: "number", maximum: 1 }),
			expect.objectContaining({ key: "region", type: "string" }),
			expect.objectContaining({
				key: "mode",
				type: "string",
				choices: ["fast", "slow"],
			}),
			expect.objectContaining({ key: "safe", type: "boolean" }),
		]);
		expect(optionFields({ type: "object", properties: {} })).toEqual([]);
	});

	it("is null for schemas the form cannot hold", () => {
		const property = (value: JsonObject) => ({
			type: "object",
			properties: { a: value },
		});
		const unsupported: (JsonValue | undefined)[] = [
			undefined,
			null,
			[],
			{ type: "string" },
			{ type: "object" },
			{ anyOf: [{ type: "object", properties: {} }] },
			property({ type: "object", properties: {} }),
			property({ type: "array", items: { type: "string" } }),
			property({ type: ["string", "null"] }),
			property({ anyOf: [{ type: "string" }, { type: "integer" }] }),
			property({ type: "integer", enum: [1, 2] }),
			property({ type: "string", enum: ["a", 1] }),
			property({ type: "string", const: "a" }),
			property({}),
		];
		for (const value of unsupported) {
			expect(optionFields(value)).toBeNull();
		}
	});
});

describe("toolOptionsView", () => {
	it("shows the options as fields, empty where not set", () => {
		expect(fieldsView({ maxChars: 5, mode: "slow", safe: false })).toEqual({
			kind: "fields",
			fields: optionFields(schema),
			values: {
				maxChars: "5",
				ratio: "",
				region: "",
				mode: "slow",
				safe: "false",
			},
		});
	});

	it("shows JSON without a supported schema", () => {
		expect(toolOptionsView(optionsDraft({ a: 1 }), undefined)).toEqual({
			kind: "json",
			text: '{\n  "a": 1\n}',
		});
		expect(
			toolOptionsView(optionsDraft(), {
				type: "object",
				properties: { a: { type: "array" } },
			}),
		).toEqual({ kind: "json", text: "" });
	});

	it("shows JSON for options the fields cannot hold", () => {
		const values: JsonObject[] = [
			{ unknown: 1 },
			{ maxChars: "5" },
			{ mode: "other" },
			{ safe: "true" },
			{ region: { code: "jp" } },
		];
		for (const value of values) {
			expect(toolOptionsView(optionsDraft(value), schema).kind).toBe("json");
		}
	});

	it("keeps an edited draft as it is", () => {
		expect(toolOptionsView(editOptionsJson("{"), schema)).toEqual({
			kind: "json",
			text: "{",
		});
		const edited = editOptionField(fieldsView(), "region", "jp");
		expect(toolOptionsView(edited, undefined)).toEqual(edited);
	});
});

describe("readToolOptions", () => {
	it("gives untouched options as they are", () => {
		const value = { anything: [1] };
		const result = readToolOptions(optionsDraft(value));
		expect(result).toEqual({ ok: true, value });
		expect(result.ok && result.value).toBe(value);
	});

	it("reads the set fields by their types and leaves out empty ones", () => {
		let draft: ToolOptionsDraft = optionsDraft({ maxChars: 5, region: "jp" });
		for (const [key, text] of [
			["maxChars", " 20 "],
			["ratio", "0.5"],
			["region", ""],
			["mode", "fast"],
			["safe", "true"],
		] as const) {
			const view = toolOptionsView(draft, schema);
			if (view.kind !== "fields") throw new Error("not fields");
			draft = editOptionField(view, key, text);
		}
		expect(readToolOptions(draft)).toEqual({
			ok: true,
			value: { maxChars: 20, ratio: 0.5, mode: "fast", safe: true },
		});
	});

	it("keeps a string as typed", () => {
		expect(
			readToolOptions(editOptionField(fieldsView(), "region", " jp ")),
		).toEqual({ ok: true, value: { region: " jp " } });
		expect(
			readToolOptions(editOptionField(fieldsView(), "region", "  ")),
		).toEqual({ ok: true, value: {} });
	});

	it("reports fields that are not numbers by their keys", () => {
		const draft = editOptionField(
			{
				...fieldsView(),
				values: { ...fieldsView().values, ratio: "abc" },
			},
			"maxChars",
			"1.5",
		);
		expect(readToolOptions(draft)).toEqual({
			ok: false,
			errors: {
				fields: { maxChars: "Enter a whole number", ratio: "Enter a number" },
			},
		});
		expect(
			readToolOptions(editOptionField(fieldsView(), "maxChars", "Infinity")),
		).toEqual({
			ok: false,
			errors: { fields: { maxChars: "Enter a number" } },
		});
	});

	it("reads JSON text as an object, empty meaning {}", () => {
		expect(readToolOptions(editOptionsJson(' {"a": 1} '))).toEqual({
			ok: true,
			value: { a: 1 },
		});
		expect(readToolOptions(editOptionsJson("  "))).toEqual({
			ok: true,
			value: {},
		});
		expect(readToolOptions(editOptionsJson("{"))).toEqual({
			ok: false,
			errors: { options: expect.stringMatching(/^Invalid JSON/), fields: {} },
		});
		expect(readToolOptions(editOptionsJson("[1]"))).toEqual({
			ok: false,
			errors: { options: "Enter a JSON object", fields: {} },
		});
	});
});

describe("compareWithSaved", () => {
	const edited = (saved: JsonObject, key: string, text: string) =>
		compareWithSaved(
			editOptionField(fieldsView(saved), key, text),
			saved,
			schema,
		);

	it("compares fields by their texts, then by what they give", () => {
		expect(edited({ maxChars: 5 }, "maxChars", "5")).toBe("same");
		expect(edited({ maxChars: 5 }, "maxChars", " 05")).toBe("equal");
		expect(edited({}, "region", "  ")).toBe("equal");
		expect(edited({ maxChars: 5 }, "maxChars", "6")).toBe("changed");
		expect(edited({ maxChars: 5 }, "maxChars", "")).toBe("changed");
		expect(edited({}, "maxChars", "x")).toBe("changed");
	});

	it("takes saved options the form cannot give back for the same when shown again", () => {
		const saves: JsonObject[] = [{ region: "" }, { maxChars: 1.5 }];
		for (const saved of saves) {
			const { region = "", maxChars = "" } = fieldsView(saved).values;
			expect(edited(saved, "region", region)).toBe("same");
			expect(edited(saved, "maxChars", maxChars)).toBe("same");
		}
	});

	it("compares JSON by its value, whatever the order of the keys", () => {
		const saved = { a: [1], b: 2 };
		const compare = (text: string) =>
			compareWithSaved(editOptionsJson(text), saved, undefined);
		expect(compare(JSON.stringify(saved, null, 2))).toBe("same");
		expect(compare('{"b": 2, "a": [1]}')).toBe("equal");
		expect(compare('{"b": 2, "a": [2]}')).toBe("changed");
		expect(compare('{"b": 2')).toBe("changed");
		expect(compareWithSaved(editOptionsJson(""), {}, undefined)).toBe("same");
	});
});

describe("option hints", () => {
	it("gives the default, the given defaults first", () => {
		expect(optionDefault(field("maxChars"))).toBe(100);
		expect(optionDefault(field("maxChars"), { maxChars: 7 })).toBe(7);
		expect(optionDefault(field("region"), { maxChars: 7 })).toBeUndefined();
	});

	it("describes the range, leaving out the bounds of safe integers", () => {
		expect(optionRange(field("maxChars"))).toBe("more than 0");
		expect(optionRange(field("ratio"))).toBe("0 to 1");
		expect(optionRange(field("region"))).toBeUndefined();
		expect(optionHint(field("maxChars"))).toBe(
			"Upper limit, in characters (more than 0)",
		);
		expect(optionHint(field("ratio"))).toBe("0 to 1");
		expect(optionHint(field("region"))).toBeUndefined();
	});

	it("puts the errors of hidden fields in one message", () => {
		const errors = { options: "Bad", fields: { a: "x", b: "y" } };
		expect(combinedOptionErrors(errors)).toBe("Bad; a: x; b: y");
		expect(combinedOptionErrors(errors, ["a"])).toBe("Bad; b: y");
		expect(combinedOptionErrors({ fields: { a: "x" } }, ["a"])).toBeUndefined();
	});
});

describe("optionIssueErrors", () => {
	it("puts the server's issues on the options they are about", () => {
		expect(
			optionIssueErrors({
				issues: [
					{ path: ["maxChars"], message: "Too small" },
					{ path: ["sites", 0], message: "Invalid URL" },
					{ path: ["maxChars"], message: "Not an integer" },
					{ path: [], message: "Unknown key: extra" },
				],
			}),
		).toEqual({
			options: "Unknown key: extra",
			fields: {
				maxChars: "Too small; Not an integer",
				sites: "0: Invalid URL",
			},
		});
		expect(
			optionIssueErrors({ issues: [{ path: ["a"], message: "Bad" }] }),
		).toEqual({ fields: { a: "Bad" } });
	});

	it("gives nothing without issues", () => {
		expect(optionIssueErrors(undefined)).toBeUndefined();
		expect(optionIssueErrors({ issues: [] })).toBeUndefined();
		expect(optionIssueErrors({ issues: [{ path: ["a"] }] })).toBeUndefined();
	});
});
