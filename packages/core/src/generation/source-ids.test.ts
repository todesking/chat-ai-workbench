import { type ContentPart, citeMarker } from "@caw/shared";
import { describe, expect, it } from "vitest";
import { maxSourceTurn, sourceIdOf } from "./source-ids.ts";

function source(sourceId: string): ContentPart {
	return { type: "source", sourceId, title: "A" };
}

function text(value: string): ContentPart {
	return { type: "text", text: value };
}

describe("maxSourceTurn", () => {
	it("looks at sources, the sources of tool results and cite markers", () => {
		const result: ContentPart = {
			type: "tool-result",
			toolCallId: "call_1",
			toolName: "web_fetch",
			isError: false,
			output: {},
			sources: [
				{ sourceId: "turn2search0", title: "A" },
				{ sourceId: "turn4search1", title: "B" },
			],
		};
		const marked = text(`A ${citeMarker(["turn11url0", "turn3url0"])} b`);
		expect(maxSourceTurn([source("turn7file0")])).toBe(7);
		expect(maxSourceTurn([result])).toBe(4);
		expect(maxSourceTurn([marked])).toBe(11);
		expect(maxSourceTurn([source("turn7file0"), marked, result])).toBe(11);
	});

	it("reads the IDs it makes", () => {
		expect(sourceIdOf(12, "search", 3)).toBe("turn12search3");
		expect(maxSourceTurn([source(sourceIdOf(12, "search", 3))])).toBe(12);
	});

	it("is -1 without IDs of the form", () => {
		expect(
			maxSourceTurn([
				source("block5"),
				source("return9search0"),
				source("turnsearch0"),
				source(`turn${"9".repeat(30)}search0`),
				text("turn8search0"),
				text("\ue200other\ue202turn8search0\ue201"),
				{ type: "reasoning", text: citeMarker(["turn8search0"]) },
			]),
		).toBe(-1);
	});
});
