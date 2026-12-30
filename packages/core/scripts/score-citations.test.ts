import { citeMarker } from "@caw/shared";
import { describe, expect, it } from "vitest";
import {
	type MarkerForm,
	scoreCitations,
	writeMarker,
} from "./score-citations.ts";

const S = "\ue200";
const E = "\ue201";
const D = "\ue202";

const SOURCES = ["turn0search0", "turn0search1", "turn1url0"];

function counts(form: MarkerForm, text: string) {
	const { visibleText: _, ...rest } = scoreCitations(text, form, SOURCES);
	return Object.fromEntries(
		Object.entries(rest).filter(([, value]) => value !== 0),
	);
}

function visible(form: MarkerForm, text: string) {
	return scoreCitations(text, form, SOURCES).visibleText;
}

describe.each(["marker", "bracket"] as const)("in the %s form", (form) => {
	const known = writeMarker(form, "turn0search0");
	const other = writeMarker(form, "turn1url0");
	const unknown = writeMarker(form, "turn7search9");

	it("counts the markers of existing sources", () => {
		const text = `One.${known}${other}\n\n二つ目。${known}`;
		expect(counts(form, text)).toEqual({ valid: 3 });
		expect(visible(form, text)).toBe(
			"One.⟦turn0search0⟧⟦turn1url0⟧\n\n二つ目。⟦turn0search0⟧",
		);
	});

	it("counts the markers of sources that do not exist", () => {
		expect(counts(form, `One.${known} Two.${unknown}`)).toEqual({
			valid: 1,
			unknown: 1,
		});
	});

	it("counts nothing in a text without citations", () => {
		const text = "Turn 0 of the search, 【重要】 [1] `code` **bold**";
		expect(counts(form, text)).toEqual({});
		expect(visible(form, text)).toBe(text);
	});

	it.each([
		"See turn0search0.",
		"出典はturn0search0です。",
		"(turn0search0)",
		"See turn7search9.",
	])("counts the bare id of %j", (text) => {
		expect(counts(form, `${text} ${known}`)).toEqual({ valid: 1, bare: 1 });
	});

	it.each([
		["a code span", `Use \`x ${known}\` here`],
		["a code span over lines", `Use \`x\n${known}\` here`],
		["a code span with two backticks", `Use \`\`a \` ${known}\`\` here`],
		["a code block", `\`\`\`js\nx ${known}\n\`\`\`\n`],
		["a code block with tildes", `~~~\nx ${known}\n~~~`],
		["a code block that is not closed", `\`\`\`\nx\n${known}`],
		["the line that closes a code block", `\`\`\`\nx\n\`\`\`${known}`],
		["bold", `**Yes.${known}**`],
		["bold with underscores", `__Yes.${known}__`],
		["bold around code", `**\`x\`${known}**`],
	])("counts the markers in %s", (_, text) => {
		expect(counts(form, text)).toEqual({ valid: 1, inCodeOrBold: 1 });
	});

	it.each([
		["code spans", `\`a\` ${known} \`b\``],
		["code blocks", `\`\`\`\na\n\`\`\`\n${known}\n\`\`\`\nb\n\`\`\``],
		["bold texts", `**a** ${known} **b**`],
		["lone markup", `2 ** 3 ${known}\n4 ** 5 and \`\n\n${known} \``],
	])("does not take what is between %s as in them", (_, text) => {
		expect(counts(form, text)).not.toHaveProperty("inCodeOrBold");
	});

	it("counts unknown markers in bold as well", () => {
		expect(counts(form, `**${known}${unknown}**`)).toEqual({
			valid: 1,
			unknown: 1,
			inCodeOrBold: 2,
		});
	});
});

describe("in the marker form", () => {
	const known = citeMarker(["turn0search0"]);

	it("counts a marker with several sources once", () => {
		const text = `One.${citeMarker(["turn0search0", "turn1url0"])}`;
		expect(counts("marker", text)).toEqual({ valid: 1 });
		expect(visible("marker", text)).toBe("One.⟦turn0search0, turn1url0⟧");
		expect(
			counts("marker", citeMarker(["turn0search0", "turn7search9"])),
		).toEqual({ unknown: 1 });
	});

	it.each([
		["is not closed", `${S}cite${D}turn0search0`],
		["is not opened", `cite${D}turn0search0${E}`],
		["lacks the family", `${S}turn0search0${E}`],
		["lacks the delimiter", `${S}citeturn0search0${E}`],
		["has a space", `${S}cite${D}turn0 search0${E}`],
		["has the wrong family", `${S}source${D}turn0search0${E}`],
		["has only the last character", `turn0search0${E}`],
		["lost its characters", "citeturn0search0"],
		["got other characters", "\ufffdcite\ufffdturn0search0\ufffd"],
		["is spelled with escapes", "\\ue200cite\\ue202turn0search0\\ue201"],
		["is spelled with code points", "<U+E200>cite<U+E202>turn0search0<U+E201>"],
	])("counts a marker that %s as malformed", (_, broken) => {
		expect(counts("marker", `One. ${broken}`)).toEqual({ malformed: 1 });
		expect(counts("marker", `One.${known} Two.${broken}`)).toEqual({
			valid: 1,
			malformed: 1,
		});
		expect(counts("marker", `One.${broken} Two.${known}`)).toEqual({
			valid: 1,
			malformed: 1,
		});
	});

	it("counts malformed markers in a row one by one", () => {
		const open = `${S}cite${D}turn0search0`;
		expect(counts("marker", `${open}${open}`)).toEqual({ malformed: 2 });
		const close = `cite${D}turn0search0${E}`;
		expect(counts("marker", `${close} and ${close}`)).toEqual({
			malformed: 2,
		});
	});

	it("shows the characters left of malformed markers", () => {
		expect(visible("marker", `One.${S}cite${D}turn0search0 Two.${E}`)).toBe(
			"One.<U+E200>cite<U+E202>turn0search0 Two.<U+E201>",
		);
	});

	it("counts ids in brackets as bare", () => {
		expect(counts("marker", "One.【turn0search0】 [turn1url0]")).toEqual({
			bare: 2,
		});
	});
});

describe("in the bracket form", () => {
	it.each([
		["is not closed", "【turn0search0"],
		["is not opened", "turn0search0】"],
		["has several ids", "【turn0search0, turn1url0】"],
		["has a line range", "【turn0search0†L1-L3】"],
		["has a space", "【turn0 search0】"],
		["has a prefix", "【cite:turn0search0】"],
		["has a number", "【1】"],
		["has square brackets", "[turn0search0]"],
		["has square brackets and several ids", "[turn0search0, turn1url0]"],
		["has full-width square brackets", "［turn0search0］"],
		["is in the other form", citeMarker(["turn0search0"])],
	])("counts a marker that %s as malformed", (_, broken) => {
		expect(counts("bracket", `One.${broken} Two.【turn1url0】`)).toEqual({
			valid: 1,
			malformed: 1,
		});
	});
});
