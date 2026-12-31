import { citeMarker } from "@caw/shared";
import { describe, expect, it } from "vitest";
import { type OutputShape, outputShape } from "./output-shape.ts";

const text = (text: string): OutputShape => ({ kind: "text", text });
const literal = (text: string): OutputShape => ({ kind: "literal", text });
const fields = (members: Record<string, OutputShape>): OutputShape => ({
	kind: "fields",
	fields: Object.entries(members).map(([name, value]) => ({ name, value })),
});
const json = (value: unknown): OutputShape => ({
	kind: "json",
	text: JSON.stringify(value, null, 2),
});

describe("outputShape", () => {
	it("gives a flat object as its members, in their order", () => {
		expect(
			outputShape({ url: "https://example.com/a", status: 200, title: "A" }),
		).toEqual(
			fields({
				url: { kind: "url", url: "https://example.com/a" },
				status: text("200"),
				title: text("A"),
			}),
		);
	});

	it("gives objects with the same members as rows", () => {
		expect(
			outputShape([
				{ name: "a.md", offset: 0 },
				{ name: "b.md", offset: 7 },
			]),
		).toEqual({
			kind: "rows",
			columns: ["name", "offset"],
			rows: [
				[text("a.md"), text("0")],
				[text("b.md"), text("7")],
			],
		});
	});

	it("gives every member of objects that differ a column", () => {
		expect(outputShape([{ name: "a" }, { size: null, name: "b" }, {}])).toEqual(
			{
				kind: "rows",
				columns: ["name", "size"],
				rows: [
					[text("a"), null],
					[text("b"), literal("null")],
					[null, null],
				],
			},
		);
	});

	it("gives citation markers as the IDs of their sources", () => {
		expect(outputShape({ citationMarker: citeMarker(["turn0file0"]) })).toEqual(
			fields({ citationMarker: text("turn0file0") }),
		);
	});

	it("does not take inherited properties for members", () => {
		expect(outputShape([{ toString: "a" }, { name: "b" }])).toEqual({
			kind: "rows",
			columns: ["toString", "name"],
			rows: [
				[text("a"), null],
				[null, text("b")],
			],
		});
	});

	it("gives strings, numbers and other single values as a list", () => {
		expect(
			outputShape(["a", 1, null, false, "", "https://example.com/"]),
		).toEqual({
			kind: "list",
			items: [
				text("a"),
				text("1"),
				literal("null"),
				literal("false"),
				literal('""'),
				{ kind: "url", url: "https://example.com/" },
			],
		});
	});

	it("applies the same rules to nested values", () => {
		expect(
			outputShape({
				query: "ferry",
				error: { code: "http_error", details: [{ message: "No" }] },
				related: ["a", "b"],
			}),
		).toEqual(
			fields({
				query: text("ferry"),
				error: fields({
					code: text("http_error"),
					details: {
						kind: "rows",
						columns: ["message"],
						rows: [[text("No")]],
					},
				}),
				related: { kind: "list", items: [text("a"), text("b")] },
			}),
		);
		expect(outputShape([{ path: ["a", 0], from: { status: 403 } }])).toEqual({
			kind: "rows",
			columns: ["path", "from"],
			rows: [
				[
					{ kind: "list", items: [text("a"), text("0")] },
					fields({ status: text("403") }),
				],
			],
		});
	});

	it("gives only what is nested deeper than three levels as JSON", () => {
		expect(
			outputShape({
				a: { b: { object: { d: 1 }, list: [1], none: {}, text: "x" } },
			}),
		).toEqual(
			fields({
				a: fields({
					b: fields({
						object: json({ d: 1 }),
						list: json([1]),
						none: literal("{}"),
						text: text("x"),
					}),
				}),
			}),
		);
		expect(outputShape([{ a: { b: [{ c: 1 }] } }])).toEqual({
			kind: "rows",
			columns: ["a"],
			rows: [
				[
					fields({
						b: { kind: "rows", columns: ["c"], rows: [[text("1")]] },
					}),
				],
			],
		});
	});

	it.each([
		[[1, { a: 1 }]],
		[[{ a: 1 }, null]],
		[[{ a: 1 }, ["b"]]],
		[
			[
				[1, 2],
				[3, 4],
			],
		],
		// A table of these would tell nothing.
		[[{}, {}]],
	])("gives only the mixed array %j as JSON", (mixed) => {
		expect(outputShape(mixed)).toEqual(json(mixed));
		expect(outputShape({ mixed, other: 1 })).toEqual(
			fields({ mixed: json(mixed), other: text("1") }),
		);
	});

	it("tells empty values apart", () => {
		const values = { a: null, b: "", c: [], d: {}, e: false, f: 0, g: " \n" };
		expect(outputShape(values)).toEqual(
			fields({
				a: literal("null"),
				b: literal('""'),
				c: literal("[]"),
				d: literal("{}"),
				e: literal("false"),
				f: text("0"),
				g: literal('" \\n"'),
			}),
		);
	});

	it.each([
		["(result left out)", text("(result left out)")],
		["a\n b ", text("a\n b ")],
		[-1.5, text("-1.5")],
		[true, literal("true")],
		[null, literal("null")],
		["", literal('""')],
		[[], literal("[]")],
		[{}, literal("{}")],
	])("takes %j, which is no object with members", (value, shape) => {
		expect(outputShape(value)).toEqual(shape);
	});

	it("tells a URL from other texts", () => {
		expect(outputShape("HTTP://example.com/a?b=c#d").kind).toBe("url");
		for (const other of [
			"https://example.com/a is down",
			"https://example.com/a\nhttps://example.com/b",
			"See https://example.com/",
			"javascript:alert(1)",
			"data:text/html,hi",
			"ftp://example.com/",
			"//example.com/",
		]) {
			expect(outputShape(other)).toEqual(text(other));
		}
	});
});
