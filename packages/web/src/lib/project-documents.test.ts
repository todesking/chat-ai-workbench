import { describe, expect, it } from "vitest";
import {
	documentTypeLabel,
	documentTypeOptions,
	formatChars,
	hasNoText,
	textPreview,
} from "./project-documents.ts";

describe("documentTypeOptions", () => {
	it("adds the types other than Markdown and Text once", () => {
		const labels = (...mediaTypes: string[]) =>
			documentTypeOptions(mediaTypes).map((option) => option.label);
		expect(labels("text/plain", "text/markdown")).toEqual(["Markdown", "Text"]);
		expect(labels("application/json", "application/json")).toEqual([
			"Markdown",
			"Text",
			"JSON",
		]);
	});
});

describe("documentTypeLabel", () => {
	it("names known types and shows others as they are", () => {
		expect(documentTypeLabel("application/pdf")).toBe("PDF");
		expect(documentTypeLabel("text/markdown; charset=utf-8")).toBe("Markdown");
		expect(documentTypeLabel("Text/Plain")).toBe("Text");
		expect(documentTypeLabel("text/x-python")).toBe("text/x-python");
	});
});

describe("formatChars", () => {
	it("groups thousands and says char for one", () => {
		expect(formatChars(0)).toBe("0 chars");
		expect(formatChars(1)).toBe("1 char");
		expect(formatChars(12345)).toBe("12,345 chars");
	});
});

describe("hasNoText", () => {
	it("is true only for a document that is not text and has no text", () => {
		expect(hasNoText({ editable: false, chars: 0 })).toBe(true);
		expect(hasNoText({ editable: false, chars: 3 })).toBe(false);
		expect(hasNoText({ editable: true, chars: 0 })).toBe(false);
	});
});

describe("textPreview", () => {
	it("is null for a short text", () => {
		expect(textPreview("one\ntwo")).toBeNull();
		expect(textPreview("a".repeat(400))).toBeNull();
	});

	it("keeps the first lines of a text with many lines", () => {
		expect(textPreview("1\n2\n3\n4\n5\n6\n7")).toBe("1\n2\n3\n4\n5\n6…");
	});

	it("cuts a long line", () => {
		expect(textPreview("a".repeat(401))).toBe(`${"a".repeat(400)}…`);
	});
});
