import { describe, expect, it } from "vitest";
import { invalidOffsetMessage, withPartNotes } from "./partial-text.ts";

const CONTINUED = "[Continued from character 5 of 20.]";
const TRUNCATED =
	"[Truncated at character 10 of 20. To read the rest, call read_it again with the same id and offset: 10.]";

describe("withPartNotes", () => {
	it.each<[string, number, number | null, string]>([
		["the whole text as it is", 0, null, "text"],
		["a part up to the end", 5, null, `${CONTINUED}\n\ntext`],
		["a part from the start", 0, 10, `text\n\n${TRUNCATED}`],
		["a part from the middle", 5, 10, `${CONTINUED}\n\ntext\n\n${TRUNCATED}`],
	])("returns %s", (_, offset, nextOffset, expected) => {
		const range = { text: "text", nextOffset };
		expect(withPartNotes(range, offset, 20, "read_it", "id")).toBe(expected);
	});
});

describe("invalidOffsetMessage", () => {
	it("accepts offsets before the end, and 0 for an empty text", () => {
		expect(invalidOffsetMessage(19, 20)).toBeUndefined();
		expect(invalidOffsetMessage(0, 0)).toBeUndefined();
	});

	it("refuses offsets from the end on", () => {
		expect(invalidOffsetMessage(20, 20)).toBe(
			"Offset 20 is not before the end of the text, which has 20 characters",
		);
	});
});
