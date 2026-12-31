import { citeMarker } from "@caw/shared";
import { describe, expect, it } from "vitest";
import { withReadableMarkers } from "./readable-markers.ts";

describe("withReadableMarkers", () => {
	it("puts the IDs of the sources in place of the markers", () => {
		expect(
			withReadableMarkers(
				`Citation Marker: ${citeMarker(["turn0url0"])}\n\nA ${citeMarker(["a", "b"])}.`,
			),
		).toBe("Citation Marker: turn0url0\n\nA a, b.");
	});

	it("keeps the lines a marker refers to", () => {
		expect(withReadableMarkers("\ue200cite\ue202a\ue202L8-L13\ue201")).toBe(
			"a (L8-L13)",
		);
	});

	it.each([
		"No marker",
		"\ue200cite\ue202unclosed",
		"\ue200image\ue202a cat\ue201",
	])("leaves %j as it is", (text) => {
		expect(withReadableMarkers(text)).toBe(text);
	});
});
