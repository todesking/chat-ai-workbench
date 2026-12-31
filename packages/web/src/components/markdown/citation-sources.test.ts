import type { SourcePart } from "@caw/shared";
import { describe, expect, it } from "vitest";
import {
	messageSources,
	resolveCitation,
	sourceName,
	textWithCitationLinks,
	toolResultSources,
} from "./citation-sources.ts";

const cite = (...ids: string[]) =>
	`\ue200cite\ue202${ids.join("\ue202")}\ue201`;

const a: SourcePart = {
	type: "source",
	sourceId: "a",
	url: "https://www.example.com/a",
	attribution: "Example [docs]",
};
const b: SourcePart = {
	type: "source",
	sourceId: "b",
	url: "https://other.org/b (1)",
	title: "B",
};
const c: SourcePart = { type: "source", sourceId: "c", title: "Title only" };
const sources = messageSources([{ type: "text", text: "x" }, a, b, c]);

describe("sourceName", () => {
	it("prefers the attribution, then the host, then the title", () => {
		expect(sourceName(a)).toBe("Example [docs]");
		expect(sourceName(b)).toBe("other.org");
		expect(sourceName(c)).toBe("Title only");
		expect(sourceName({ ...c, url: "not a url" })).toBe("Title only");
		expect(
			sourceName({ type: "source", sourceId: "d", url: "https://www.d.io/" }),
		).toBe("d.io");
	});
});

describe("toolResultSources", () => {
	it("gives the sources by their ID, as the source parts of a message", () => {
		const { type: _, ...source } = a;
		expect(toolResultSources([source])).toEqual(new Map([["a", a]]));
	});
});

describe("resolveCitation", () => {
	it("names the first source and counts the others", () => {
		expect(resolveCitation(["b", "a", "x"], sources)).toEqual({
			found: [b, a],
			missing: ["x"],
			label: "other.org +2",
		});
		expect(resolveCitation(["a", "a"], sources).label).toBe("Example [docs]");
	});

	it("shows the ids when no source is found", () => {
		expect(resolveCitation(["x", "y"], sources)).toEqual({
			found: [],
			missing: ["x", "y"],
			label: "x +1",
		});
	});
});

describe("textWithCitationLinks", () => {
	it("replaces markers with links to their sources", () => {
		expect(textWithCitationLinks(`Fast.${cite("a")}`, sources)).toBe(
			"Fast. ([Example \\[docs\\]](https://www.example.com/a))",
		);
		expect(
			textWithCitationLinks(`Fast. ${cite("a", "b")} More.`, sources),
		).toBe(
			"Fast. ([Example \\[docs\\]](https://www.example.com/a), [other.org](https://other.org/b%20%281%29)) More.",
		);
	});

	it("drops sources without a URL, unknown ids and other families", () => {
		expect(
			textWithCitationLinks(
				`A ${cite("c")}B${cite("x")} C\ue200entity\ue202e\ue201.`,
				sources,
			),
		).toBe("A B C.");
		expect(
			textWithCitationLinks(`${cite("c", "a")}${cite("a")}`, sources),
		).toBe(
			"([Example \\[docs\\]](https://www.example.com/a)) ([Example \\[docs\\]](https://www.example.com/a))",
		);
	});
});
