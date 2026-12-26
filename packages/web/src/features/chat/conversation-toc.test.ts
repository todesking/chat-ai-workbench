import { describe, expect, it } from "vitest";
import {
	buildToc,
	flattenToc,
	NO_TEXT_LABEL,
	type TocHeading,
	type TocItem,
	type TocMessage,
	userLabel,
} from "./conversation-toc.ts";

const user = (id: string, text: string): TocMessage => ({
	id,
	role: "user",
	text,
});

const reply = (id: string, ...headings: [number, string][]): TocMessage => ({
	id,
	role: "assistant",
	headings: headings.map(([level, text]): TocHeading => ({ level, text })),
	versions: 1,
});

type Outline = (string | [string, Outline])[];

// The labels as nested lists, for comparing structures.
function outline(items: readonly TocItem[]): Outline {
	return items.map((item) =>
		item.children.length === 0
			? item.label
			: [item.label, outline(item.children)],
	);
}

describe("buildToc", () => {
	it("puts each reply's headings under the user message it follows", () => {
		const items = buildToc([
			user("u1", "First question"),
			reply("a1", [1, "Heading 1"], [2, "Heading 2"], [1, "Heading 3"]),
			user("u2", "Second question"),
			reply("a2", [1, "Heading 4"]),
		]);
		expect(outline(items)).toEqual([
			["First question", [["Heading 1", ["Heading 2"]], "Heading 3"]],
			["Second question", ["Heading 4"]],
		]);
		expect(flattenToc(items).map((item) => item.target)).toEqual([
			{ messageId: "u1" },
			{ messageId: "a1", heading: 0 },
			{ messageId: "a1", heading: 1 },
			{ messageId: "a1", heading: 2 },
			{ messageId: "u2" },
			{ messageId: "a2", heading: 0 },
		]);
		expect(new Set(flattenToc(items).map((item) => item.key)).size).toBe(6);
	});

	it("gives a user message no children when its reply has no headings", () => {
		const items = buildToc([
			user("u1", "Question"),
			reply("a1"),
			user("u2", "Next"),
		]);
		expect(outline(items)).toEqual(["Question", "Next"]);
	});

	it("puts the shallowest level of each reply one level below its user message", () => {
		const items = buildToc([
			user("u1", "Q1"),
			reply("a1", [2, "A"], [3, "B"], [2, "C"]),
			user("u2", "Q2"),
			reply("a2", [3, "D"], [4, "E"]),
		]);
		expect(outline(items)).toEqual([
			["Q1", [["A", ["B"]], "C"]],
			["Q2", [["D", ["E"]]]],
		]);
	});

	it("leaves out headings deeper than three levels", () => {
		const items = buildToc([
			user("u1", "Q"),
			reply(
				"a1",
				[1, "One"],
				[2, "Two"],
				[3, "Three"],
				[4, "Four"],
				[5, "Five"],
				[2, "Two again"],
			),
		]);
		expect(outline(items)).toEqual([
			["Q", [["One", [["Two", ["Three"]], "Two again"]]]],
		]);
		expect(flattenToc(items).at(-1)?.target).toEqual({
			messageId: "a1",
			heading: 5,
		});
	});

	it("closes up skipped levels", () => {
		const items = buildToc([
			user("u1", "Q"),
			reply("a1", [2, "A"], [4, "B"], [6, "C"], [3, "D"]),
		]);
		expect(outline(items)).toEqual([["Q", [["A", [["B", ["C"]], "D"]]]]]);
	});

	it("starts the level over for each reply", () => {
		const items = buildToc([
			user("u1", "Q"),
			reply("a1", [1, "A"], [2, "B"]),
			reply("a2", [3, "C"]),
		]);
		expect(outline(items)).toEqual([["Q", [["A", ["B"]], "C"]]]);
	});

	it("lists headings before any user message at the top level", () => {
		expect(outline(buildToc([reply("a1", [2, "Intro"])]))).toEqual(["Intro"]);
	});
});

describe("the versions of a reply", () => {
	const versions = (id: string, count: number): TocMessage => ({
		id,
		role: "assistant",
		headings: [{ level: 1, text: `Heading of ${id}` }],
		versions: count,
	});
	const counts = (messages: readonly TocMessage[]) =>
		flattenToc(buildToc(messages)).map((item) => [
			item.label,
			item.replyVersions,
		]);

	it("are counted on the user message when there are several", () => {
		expect(
			counts([
				user("u1", "Q1"),
				versions("a1", 1),
				user("u2", "Q2"),
				versions("a2", 3),
			]),
		).toEqual([
			["Q1", undefined],
			["Heading of a1", undefined],
			["Q2", 3],
			["Heading of a2", undefined],
		]);
	});

	it("are not counted for a user message without a reply", () => {
		expect(
			counts([user("u1", "Q1"), user("u2", "Q2"), versions("a2", 2)]),
		).toEqual([
			["Q1", undefined],
			["Q2", 2],
			["Heading of a2", undefined],
		]);
		expect(counts([user("u1", "Q1")])).toEqual([["Q1", undefined]]);
	});

	it("are those of the reply right after the user message", () => {
		expect(
			counts([user("u1", "Q1"), versions("a1", 2), versions("a2", 3)])[0],
		).toEqual(["Q1", 2]);
		expect(
			counts([user("u1", "Q1"), versions("a1", 1), versions("a2", 3)])[0],
		).toEqual(["Q1", undefined]);
		expect(counts([versions("a1", 2)])).toEqual([["Heading of a1", undefined]]);
	});
});

describe("userLabel", () => {
	it("shows the first line that is not blank", () => {
		expect(userLabel("\n  \n  Hello there  \nsecond line")).toEqual({
			label: "Hello there",
			title: "Hello there  \nsecond line",
		});
	});

	it("cuts a long line with an ellipsis", () => {
		const line = `${"a".repeat(39)} bcdefghij`;
		const { label, title } = userLabel(line);
		expect(label).toBe(`${"a".repeat(39)}…`);
		expect(title).toBe(line);
		expect(userLabel("x".repeat(40)).label).toBe("x".repeat(40));
	});

	it("counts code points", () => {
		const line = "😀".repeat(41);
		expect(userLabel(line).label).toBe(`${"😀".repeat(40)}…`);
	});

	it("labels a message without text", () => {
		expect(userLabel("")).toEqual({
			label: NO_TEXT_LABEL,
			title: NO_TEXT_LABEL,
		});
		expect(buildToc([user("u1", " \n ")])[0]?.label).toBe(NO_TEXT_LABEL);
	});
});
