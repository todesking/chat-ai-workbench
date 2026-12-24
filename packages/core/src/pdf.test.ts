import { describe, expect, it } from "vitest";
import { extractPdf, pdfDateToIso } from "./pdf.ts";
import { pdfBytes } from "./tools/web-fetch/fixtures.ts";

describe("pdfDateToIso", () => {
	it.each([
		["D:20260102030405Z", "2026-01-02T03:04:05.000Z"],
		["D:20260102030405+09'00'", "2026-01-01T18:04:05.000Z"],
		["D:20260102030405-05'30", "2026-01-02T08:34:05.000Z"],
		["D:20260102030405", "2026-01-02T03:04:05.000Z"],
		["D:2026", "2026-01-01T00:00:00.000Z"],
		["D:202602", "2026-02-01T00:00:00.000Z"],
	])("converts %s", (value, expected) => {
		expect(pdfDateToIso(value)).toBe(expected);
	});

	it.each(["", "2026-01-02", "D:20261302", "D:20260230", "D:20260102250000"])(
		"rejects %j",
		(value) => {
			expect(pdfDateToIso(value)).toBeUndefined();
		},
	);
});

describe("extractPdf", () => {
	it("leaves the metadata out when it is missing or blank", async () => {
		const result = await extractPdf(
			pdfBytes({ pages: [["text"]], info: { Title: "  ", Author: "" } }),
			new AbortController().signal,
		);
		expect(result).toEqual({
			title: null,
			pageCount: 1,
			text: "--- Page 1 ---\ntext",
		});
	});

	it("tells a PDF without text from one it cannot read", async () => {
		const signal = new AbortController().signal;
		expect(await extractPdf(pdfBytes({ pages: [[], []] }), signal)).toEqual({
			error:
				"No text could be extracted from the PDF (it may contain only images)",
			reason: "no_text",
		});
		expect(
			await extractPdf(new TextEncoder().encode("%PDF-1.7\nbroken"), signal),
		).toEqual({ error: "The PDF could not be parsed", reason: "unreadable" });
	});

	it("throws the reason when the signal is already aborted", async () => {
		const controller = new AbortController();
		controller.abort(new Error("stopped"));
		await expect(
			extractPdf(pdfBytes({ pages: [["text"]] }), controller.signal),
		).rejects.toThrow("stopped");
	});
});
