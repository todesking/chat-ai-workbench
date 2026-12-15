import { describe, expect, it } from "vitest";
import type { JsonValue } from "./json-value.ts";
import {
	applyMergePatch,
	createMergePatch,
	jsonEquals,
	MergePatchError,
} from "./merge-patch.ts";
import type { GenerationSettings } from "./settings.ts";

// RFC 7386 Appendix A.
const rfcExamples: [JsonValue, JsonValue, JsonValue][] = [
	[{ a: "b" }, { a: "c" }, { a: "c" }],
	[{ a: "b" }, { b: "c" }, { a: "b", b: "c" }],
	[{ a: "b" }, { a: null }, {}],
	[{ a: "b", b: "c" }, { a: null }, { b: "c" }],
	[{ a: ["b"] }, { a: "c" }, { a: "c" }],
	[{ a: "c" }, { a: ["b"] }, { a: ["b"] }],
	[{ a: { b: "c" } }, { a: { b: "d", c: null } }, { a: { b: "d" } }],
	[{ a: [{ b: "c" }] }, { a: [1] }, { a: [1] }],
	[
		["a", "b"],
		["c", "d"],
		["c", "d"],
	],
	[{ a: "b" }, ["c"], ["c"]],
	[{ a: "foo" }, null, null],
	[{ a: "foo" }, "bar", "bar"],
	[{ e: null }, { a: 1 }, { e: null, a: 1 }],
	[[1, 2], { a: "b", c: null }, { a: "b" }],
	[{}, { a: { bb: { ccc: null } } }, { a: { bb: {} } }],
];

describe("applyMergePatch", () => {
	it.each(rfcExamples)("RFC 7386 example: %j + %j", (target, patch, result) => {
		expect(applyMergePatch(target, patch)).toEqual(result);
	});

	it("does not modify its arguments", () => {
		const target = { a: { b: 1 }, list: [1] };
		const patch = { a: { c: 2 }, list: [2] };
		const result = applyMergePatch(target, patch);
		expect(result).toEqual({ a: { b: 1, c: 2 }, list: [2] });
		expect(target).toEqual({ a: { b: 1 }, list: [1] });
		expect(patch).toEqual({ a: { c: 2 }, list: [2] });
		patch.list.push(3);
		expect(result).toEqual({ a: { b: 1, c: 2 }, list: [2] });
	});

	it("treats __proto__ as an ordinary key", () => {
		const patch = JSON.parse('{"__proto__": {"polluted": true}}');
		const result = applyMergePatch({}, patch);
		expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
		expect(JSON.stringify(result)).toBe('{"__proto__":{"polluted":true}}');
		expect(Object.prototype).not.toHaveProperty("polluted");
	});

	it("applies to an undefined target", () => {
		expect(applyMergePatch(undefined, { a: 1, b: null })).toEqual({ a: 1 });
	});
});

describe("createMergePatch", () => {
	const pairs: [string, JsonValue, JsonValue][] = [
		[
			"identical objects",
			{ a: 1, b: { c: [1, 2] } },
			{ a: 1, b: { c: [1, 2] } },
		],
		["changed scalar", { a: 1 }, { a: 2 }],
		["added and removed keys", { a: 1, b: 2 }, { b: 2, c: 3 }],
		[
			"nested changes",
			{ a: { b: 1, c: 2, d: { e: 1 } } },
			{ a: { b: 1, c: 3, d: { f: 2 } } },
		],
		["array replaced whole", { a: [1, 2, 3] }, { a: [1, 3] }],
		["array with nulls", { a: [1] }, { a: [null, { b: null }] }],
		["object to scalar", { a: { b: 1 } }, { a: "x" }],
		["scalar to object", { a: "x" }, { a: { b: 1 } }],
		["object to array", { a: { b: 1 } }, { a: [1] }],
		["root object to array", { a: 1 }, [1]],
		["root array to object", [1], { a: 1 }],
		["root to null", { a: 1 }, null],
		["existing null kept", { a: null, b: 1 }, { a: null, b: 2 }],
		["empty object added", { a: 1 }, { a: 1, b: {} }],
		[
			"settings-like",
			{
				provider: "anthropic",
				model: "m1",
				presetId: "p1",
				params: { temperature: 0.5, topP: 0.9 },
				extraBody: { a: { b: 1 } },
			},
			{
				provider: "openai",
				model: "m2",
				system: "Be brief.",
				params: { temperature: 0.7 },
				providerOptions: { openai: { reasoningEffort: "low" } },
			},
		],
	];

	it.each(pairs)("round-trips: %s", (_name, from, to) => {
		const patch = createMergePatch(from, to);
		expect(applyMergePatch(from, patch)).toEqual(to);
		const full = createMergePatch(from, to, { includeUnchanged: true });
		expect(applyMergePatch(from, full)).toEqual(to);
	});

	it("writes unchanged members with includeUnchanged", () => {
		expect(
			createMergePatch(
				{ a: 1, b: { c: 1, d: 2 }, e: null, f: [1] },
				{ a: 1, b: { c: 2, d: 2 }, e: null, g: true },
				{ includeUnchanged: true },
			),
		).toEqual({ a: 1, b: { c: 2, d: 2 }, f: null, g: true });
	});

	it("produces minimal patches", () => {
		expect(
			createMergePatch({ a: 1, b: { c: 1 } }, { a: 1, b: { c: 1 } }),
		).toEqual({});
		expect(
			createMergePatch(
				{ a: 1, b: { c: 1, d: 2 }, e: [1] },
				{ a: 1, b: { c: 2, d: 2 }, f: true },
			),
		).toEqual({ b: { c: 2 }, e: null, f: true });
	});

	it("rejects null object members that a merge patch cannot express", () => {
		expect(() => createMergePatch({}, { a: null })).toThrow(MergePatchError);
		expect(() => createMergePatch({ a: 1 }, { a: null })).toThrow(
			MergePatchError,
		);
		expect(() =>
			createMergePatch({ a: "x" }, { a: { b: { c: null } } }),
		).toThrow(MergePatchError);
		expect(() => createMergePatch({ a: { b: 1 } }, { a: { b: null } })).toThrow(
			expect.objectContaining({ path: ["a", "b"] }),
		);
	});
});

describe("jsonEquals", () => {
	it("compares structurally, ignoring key order and undefined members", () => {
		expect(
			jsonEquals({ a: 1, b: [1, { c: 2 }] }, { b: [1, { c: 2 }], a: 1 }),
		).toBe(true);
		const withUndefined: GenerationSettings = {
			provider: "p",
			model: "m",
			system: undefined,
		};
		expect(jsonEquals({ provider: "p", model: "m" }, withUndefined)).toBe(true);
		expect(jsonEquals({ a: 1 }, { a: 2 })).toBe(false);
		expect(jsonEquals([1, 2], [2, 1])).toBe(false);
		expect(jsonEquals({ a: null }, {})).toBe(false);
		expect(jsonEquals([], {})).toBe(false);
	});
});
