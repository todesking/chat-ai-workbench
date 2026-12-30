import { describe, expect, it } from "vitest";
import {
	citeMarker,
	findCitationMarkers,
	openCitationMarkerStart,
	parseCitationMarker,
	replaceCitationMarkers,
	stripCitationMarkers,
} from "./citations.ts";

const S = "\ue200";
const E = "\ue201";
const D = "\ue202";

function marker(...fields: string[]): string {
	return `${S}${fields.join(D)}${E}`;
}

describe("findCitationMarkers", () => {
	it("finds a marker with one source", () => {
		const text = `Rust is fast. ${marker("cite", "turn0search3")} More.`;
		expect(findCitationMarkers(text)).toEqual([
			{
				start: 14,
				end: 14 + marker("cite", "turn0search3").length,
				family: "cite",
				fields: ["turn0search3"],
				sourceIds: ["turn0search3"],
				locator: null,
			},
		]);
	});

	it("finds several sources and a locator", () => {
		const [found] = findCitationMarkers(
			marker("cite", "turn2file5", "turn2file1", "L8-L13"),
		);
		expect(found).toMatchObject({
			sourceIds: ["turn2file5", "turn2file1"],
			locator: "L8-L13",
		});
		expect(
			findCitationMarkers(marker("cite", "turn0file0", "L8"))[0],
		).toMatchObject({ sourceIds: ["turn0file0"], locator: "L8" });
	});

	it("takes a lone field as a source id", () => {
		expect(findCitationMarkers(marker("cite", "L8"))[0]).toMatchObject({
			sourceIds: ["L8"],
			locator: null,
		});
	});

	it("finds markers in order", () => {
		const text = `a${marker("cite", "block5")}b${marker("cite", "turn1url2")}`;
		expect(findCitationMarkers(text).map((m) => m.sourceIds)).toEqual([
			["block5"],
			["turn1url2"],
		]);
	});

	it("parses other families without source ids", () => {
		expect(
			findCitationMarkers(marker("genui", '{"a":"b c"}'))[0],
		).toMatchObject({
			family: "genui",
			fields: ['{"a":"b c"}'],
			sourceIds: [],
			locator: null,
		});
	});

	it.each([
		["unclosed", `${S}cite${D}turn0search3`],
		["an empty family", `${S}${D}turn0search3${E}`],
		["no fields", `${S}cite${E}`],
		["a family with spaces", `${S}ci te${D}x${E}`],
		["an invalid source id", `${S}cite${D}turn 0${E}`],
		["an empty source id", `${S}cite${D}${D}L1${E}`],
		["a line break", `${S}cite${D}turn0\n${E}`],
	])("leaves %s alone", (_, text) => {
		expect(findCitationMarkers(text)).toEqual([]);
	});

	it("finds a marker after an unclosed start", () => {
		const text = `${S}cite ${marker("cite", "a")}`;
		expect(findCitationMarkers(text)).toMatchObject([
			{ start: 6, sourceIds: ["a"] },
		]);
	});
});

describe("parseCitationMarker", () => {
	it("parses the text between start and stop", () => {
		expect(parseCitationMarker(`cite${D}a${D}L1-L2`)).toEqual({
			family: "cite",
			fields: ["a", "L1-L2"],
			sourceIds: ["a"],
			locator: "L1-L2",
		});
		expect(parseCitationMarker("cite")).toBeNull();
	});
});

describe("citeMarker", () => {
	it("makes the marker of one source", () => {
		expect(citeMarker(["turn0search3"])).toBe(marker("cite", "turn0search3"));
	});

	it("makes one marker of several sources", () => {
		expect(citeMarker(["turn0search3", "turn1url0"])).toBe(
			marker("cite", "turn0search3", "turn1url0"),
		);
	});

	it.each([
		[["turn0search3"]],
		[["turn2file5", "turn2file1", "block_5-a"]],
		// Alone, it is an id rather than a locator.
		[["L8"]],
	])("is read back as %j", (sourceIds) => {
		const text = `Before ${citeMarker(sourceIds)} after`;
		expect(findCitationMarkers(text)).toMatchObject([
			{ family: "cite", sourceIds, locator: null },
		]);
	});

	it.each([
		["no ids", []],
		["an empty id", [""]],
		["an id with a space", ["turn0 search3"]],
		["an id with a delimiter", [`a${D}b`]],
		["a last id that looks like a locator", ["turn0file0", "L8-L13"]],
	])("rejects %s", (_, sourceIds) => {
		expect(() => citeMarker(sourceIds)).toThrow("Cannot be cited");
	});
});

describe("replaceCitationMarkers", () => {
	it("replaces each marker", () => {
		const text = `a ${marker("cite", "x")} b ${marker("cite", "y", "z")} c`;
		expect(
			replaceCitationMarkers(text, (m) => `[${m.sourceIds.join(",")}]`),
		).toBe("a [x] b [y,z] c");
	});

	it("strips markers of every family and keeps the rest", () => {
		const text = `a${marker("cite", "x")}b${marker("entity", "y")}${S}c`;
		expect(stripCitationMarkers(text)).toBe(`ab${S}c`);
	});
});

describe("openCitationMarkerStart", () => {
	it("finds a marker still being written at the end", () => {
		expect(openCitationMarkerStart(`Text ${S}cite${D}tu`)).toBe(5);
		expect(openCitationMarkerStart(`Text ${S}`)).toBe(5);
	});

	it("is null for closed markers and text without them", () => {
		expect(openCitationMarkerStart(`Text ${marker("cite", "a")}`)).toBeNull();
		expect(openCitationMarkerStart("Text")).toBeNull();
		expect(openCitationMarkerStart(`${S}cite\nmore`)).toBeNull();
	});
});
