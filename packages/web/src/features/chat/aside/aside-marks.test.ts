import { describe, expect, it } from "vitest";
import type { ContentPart } from "../../../api/types.ts";
import type { AsideGroup } from "../conversation-tree.ts";
import { asideMarkLabel, asideMarks } from "./aside-marks.ts";

function group(quote: string, leaf: string, askedAt: number): AsideGroup {
	return {
		quote,
		count: 1,
		latestLeafId: leaf,
		newestRoot: { id: `r-${leaf}`, createdAt: askedAt },
	};
}

const content: ContentPart[] = [
	{ type: "reasoning", text: "alpha beta" },
	{ type: "text", text: "alpha beta gamma" },
	{ type: "tool-call", toolCallId: "t", toolName: "x", input: {} },
	{ type: "text", text: "delta beta \\(x\\)" },
];

describe("asideMarks", () => {
	it("marks each quote where it first appears in the text parts", () => {
		const marks = asideMarks(content, [
			group("beta", "l1", 1),
			group("delta", "l2", 2),
			group("\\(x\\)", "l3", 3),
		]);
		expect([...marks.keys()].sort()).toEqual([1, 3]);
		expect(marks.get(1)).toEqual([
			{ start: 6, end: 10, id: "l1", label: "Aside: beta" },
		]);
		expect(marks.get(3)).toEqual([
			{ start: 0, end: 5, id: "l2", label: "Aside: delta" },
			{ start: 11, end: 16, id: "l3", label: "Aside: \\(x\\)" },
		]);
	});

	it("leaves out quotes that are not found", () => {
		const marks = asideMarks(content, [
			group("$$x$$", "l1", 1),
			group("beta gamma\n\ndelta", "l2", 2),
			group("", "l3", 3),
		]);
		expect(marks.size).toBe(0);
	});

	it("orders the marks by when their quote was last asked about", () => {
		const marks = asideMarks(content, [
			group("beta gamma", "newer", 5),
			group("alpha beta", "older", 2),
		]);
		expect(marks.get(1)?.map((mark) => mark.id)).toEqual(["older", "newer"]);
	});
});

describe("asideMarkLabel", () => {
	it("names a mark with the start of its quote on one line", () => {
		expect(asideMarkLabel("Some **bold**\n\nwords")).toBe(
			"Aside: Some **bold** words",
		);
		expect(asideMarkLabel(`${"あ".repeat(39)}😀tail`)).toBe(
			`Aside: ${"あ".repeat(39)}😀…`,
		);
	});
});
