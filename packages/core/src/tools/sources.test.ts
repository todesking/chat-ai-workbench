import { findCitationMarkers } from "@caw/shared";
import { describe, expect, it } from "vitest";
import { parsePublishedAt, withMarkerLine } from "./sources.ts";

describe("withMarkerLine", () => {
	it("puts the marker before the text", () => {
		const text = withMarkerLine("turn0url0", "body");
		expect(text).toBe(
			"Citation Marker: \ue200cite\ue202turn0url0\ue201\n\nbody",
		);
		expect(findCitationMarkers(text)).toMatchObject([
			{ sourceIds: ["turn0url0"] },
		]);
	});
});

describe("parsePublishedAt", () => {
	it.each([
		["2026-01-02", Date.UTC(2026, 0, 2)],
		["2026-01-02T03:04:05Z", Date.UTC(2026, 0, 2, 3, 4, 5)],
		[" 2026-01-02T03:04:05+09:00 ", Date.UTC(2026, 0, 1, 18, 4, 5)],
	])("reads %j", (text, time) => {
		expect(parsePublishedAt(text)).toBe(time);
	});

	it.each([
		undefined,
		null,
		"",
		"about 2 days ago",
		"May 2001",
		"2026",
		"2026-13-45",
	])("does not read %j", (text) => {
		expect(parsePublishedAt(text)).toBeUndefined();
	});
});
