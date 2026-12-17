import { describe, expect, it } from "vitest";
import { documentMediaType, textDocumentMediaType } from "./media-type.ts";

const unsupported = expect.objectContaining({
	name: "DocumentError",
	code: "unsupported_media_type",
});

describe("documentMediaType", () => {
	it.each([
		["text/plain; charset=utf-8", "notes.pdf", "text/plain"],
		["Text/Markdown", "notes", "text/markdown"],
		["text/x-python", "main.py", "text/x-python"],
		["application/json", "data.bin", "application/json"],
		["application/pdf", "paper.txt", "application/pdf"],
	])("takes the Content-Type %j (file %j)", (contentType, name, expected) => {
		expect(documentMediaType(contentType, name)).toBe(expected);
	});

	it.each([
		["notes.md", "text/markdown"],
		["notes.MARKDOWN", "text/markdown"],
		["notes.txt", "text/plain"],
		["table.csv", "text/csv"],
		["data.json", "application/json"],
		["page.html", "text/html"],
		["paper.v2.pdf", "application/pdf"],
	])("takes the extension of %j without a Content-Type", (name, expected) => {
		expect(documentMediaType(undefined, name)).toBe(expected);
		expect(documentMediaType("", name)).toBe(expected);
		expect(documentMediaType("application/octet-stream", name)).toBe(expected);
	});

	it.each([
		["image/png", "picture.txt"],
		["application/zip", "archive.md"],
		["text/", "notes.md"],
		[null, "picture.png"],
		["application/octet-stream", "README"],
		["", "archive.tar.gz"],
	])("refuses the Content-Type %j with %j", (contentType, name) => {
		expect(() => documentMediaType(contentType, name)).toThrow(unsupported);
	});
});

describe("textDocumentMediaType", () => {
	it("takes text types without parameters", () => {
		expect(textDocumentMediaType("text/csv; charset=utf-8")).toBe("text/csv");
		expect(textDocumentMediaType("application/json")).toBe("application/json");
	});

	it("refuses other types", () => {
		expect(() => textDocumentMediaType("application/pdf")).toThrow(unsupported);
	});
});
