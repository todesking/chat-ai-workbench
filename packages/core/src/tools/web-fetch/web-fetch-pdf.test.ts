import { describe, expect, it } from "vitest";
import { type TestToolContext, testToolContext } from "../test-helpers.ts";
import type { ToolResult } from "../types.ts";
import { JAPANESE, pdfBytes } from "./fixtures.ts";
import {
	asObject,
	bodyText,
	cacheEntries,
	html,
	routes,
	run,
} from "./test-helpers.ts";

describe("web_fetch PDF", () => {
	const url = "https://example.com/paper.pdf";
	const paper = pdfBytes({
		pages: [
			["A Study of Things", "The abstract (in short)."],
			["Second page."],
		],
		info: {
			Title: "A Study of Things",
			Author: "Jane Writer",
			CreationDate: "D:20260102030405+09'00'",
		},
	});
	const paperText =
		"--- Page 1 ---\nA Study of Things\nThe abstract (in short).\n\n--- Page 2 ---\nSecond page.";

	function pdf(
		body: Uint8Array<ArrayBuffer> = paper,
		contentType = "application/pdf",
	) {
		return html(body, contentType);
	}

	function rawBytes(ctx: TestToolContext, result: ToolResult) {
		return ctx.blobs.get(result.raw?.blobHash ?? "")?.data;
	}

	it("returns the text of each page after a page line and keeps the raw PDF", async () => {
		const fetch = routes({ [url]: pdf() });
		const ctx = testToolContext({ fetch });
		const result = await run(ctx, url);

		expect(result.isError).toBeUndefined();
		expect(result.output).toEqual({
			url,
			finalUrl: url,
			status: 200,
			source: "direct",
			title: "A Study of Things",
			byline: "Jane Writer",
			publishedTime: "2026-01-01T18:04:05.000Z",
			pageCount: 2,
			fetchedAt: "2026-01-02T03:04:05.000Z",
			totalChars: paperText.length,
			offset: 0,
			nextOffset: null,
			truncated: false,
			cached: false,
		});
		expect(bodyText(ctx, result)).toBe(paperText);
		expect(result.body?.mediaType).toBe("text/plain; charset=utf-8");
		expect(result.raw?.mediaType).toBe("application/pdf");
		expect(rawBytes(ctx, result)).toEqual(paper);
		expect(fetch.mock.calls[0]?.[1].headers.accept).toContain(
			"application/pdf;q=0.8",
		);
	});

	it("extracts Japanese text in a non-embedded CJK font through the CMaps", async () => {
		const ctx = testToolContext({
			fetch: routes({
				[url]: pdf(
					pdfBytes({
						font: "japanese",
						pages: [[JAPANESE.title, JAPANESE.sentence]],
						info: { Title: JAPANESE.title },
					}),
				),
			}),
		});
		const result = await run(ctx, url);
		expect(result.output).toMatchObject({
			title: JAPANESE.title,
			pageCount: 1,
		});
		expect(bodyText(ctx, result)).toBe(
			`--- Page 1 ---\n${JAPANESE.title}\n${JAPANESE.sentence}`,
		);
	});

	it("keeps the page line of a page without text", async () => {
		const ctx = testToolContext({
			fetch: routes({ [url]: pdf(pdfBytes({ pages: [[], ["text"], []] })) }),
		});
		const result = await run(ctx, url);
		expect(result.output).toMatchObject({ title: null, pageCount: 3 });
		expect(asObject(result.output)).not.toHaveProperty("byline");
		expect(asObject(result.output)).not.toHaveProperty("publishedTime");
		expect(bodyText(ctx, result)).toBe(
			"--- Page 1 ---\n\n--- Page 2 ---\ntext\n\n--- Page 3 ---",
		);
	});

	it.each([
		"application/x-pdf",
		"application/octet-stream",
		"binary/octet-stream",
		"Application/Octet-Stream; name=paper.pdf",
	])("extracts a %s body as a PDF", async (contentType) => {
		const ctx = testToolContext({
			fetch: routes({ [url]: pdf(paper, contentType) }),
		});
		const result = await run(ctx, url);
		expect(result.output).toMatchObject({ pageCount: 2 });
		expect(bodyText(ctx, result)).toBe(paperText);
		expect(result.raw?.mediaType).toBe(contentType);
	});

	it("refuses an octet-stream body without the PDF header in its first 1024 bytes", async () => {
		const encoder = new TextEncoder();
		const fetch = routes({
			"https://example.com/data.bin": pdf(
				encoder.encode("not a pdf"),
				"application/octet-stream",
			),
			"https://example.com/late.bin": pdf(
				encoder.encode(`${"x".repeat(1020)}%PDF-1.7`),
				"application/octet-stream",
			),
		});
		const ctx = testToolContext({ fetch });
		for (const target of [
			"https://example.com/data.bin",
			"https://example.com/late.bin",
		]) {
			await expect(run(ctx, target)).resolves.toEqual({
				isError: true,
				output: {
					url: target,
					error: "unsupported_type",
					message:
						"Unsupported content type: application/octet-stream (the body is not a PDF)",
					status: 200,
				},
			});
		}
		expect(ctx.blobs.size).toBe(0);
		expect(cacheEntries(ctx).size).toBe(0);
	});

	it.each([
		[
			"a PDF without text",
			pdfBytes({ pages: [[], []] }),
			"No text could be extracted from the PDF (it may contain only images)",
		],
		[
			"a broken PDF",
			new TextEncoder().encode("%PDF-1.7\nnot really a PDF"),
			"The PDF could not be parsed",
		],
	])(
		"fails on %s, keeping and caching the raw body",
		async (_name, body, message) => {
			const fetch = routes({ [url]: pdf(body) });
			const ctx = testToolContext({ fetch });
			const result = await run(ctx, url);
			expect(result).toEqual({
				isError: true,
				output: { url, error: "extraction_failed", message, status: 200 },
				raw: { blobHash: expect.any(String), mediaType: "application/pdf" },
			});
			expect(rawBytes(ctx, result)).toEqual(body);
			await expect(run(ctx, url)).resolves.toEqual(result);
			expect(fetch).toHaveBeenCalledTimes(1);
		},
	);

	it("accepts a PDF over maxBytes up to maxPdfBytes", async () => {
		const limits = { maxBytes: 100, maxPdfBytes: paper.byteLength };
		const declared = (contentType: string) => () =>
			new Response(paper, {
				status: 200,
				headers: {
					"content-type": contentType,
					"content-length": String(paper.byteLength),
				},
			});
		const ctx = testToolContext({
			fetch: routes({
				"https://example.com/a.pdf": pdf(),
				"https://example.com/declared.pdf": declared("application/pdf"),
				"https://example.com/a.bin": declared("application/octet-stream"),
				"https://example.com/a.html": html("x".repeat(101)),
			}),
		});
		for (const target of [
			"https://example.com/a.pdf",
			"https://example.com/declared.pdf",
			"https://example.com/a.bin",
		]) {
			const result = await run(ctx, target, { cacheMaxAge: 0 }, limits);
			expect(result.output).toMatchObject({ pageCount: 2 });
		}
		await expect(
			run(ctx, "https://example.com/a.html", {}, limits),
		).resolves.toMatchObject({
			isError: true,
			output: {
				error: "too_large",
				message: "The response body exceeds 100 bytes",
			},
		});
		for (const target of [
			"https://example.com/a.pdf",
			"https://example.com/declared.pdf",
			"https://example.com/a.bin",
		]) {
			const result = await run(
				ctx,
				target,
				{ cacheMaxAge: 0 },
				{ ...limits, maxPdfBytes: paper.byteLength - 1 },
			);
			expect(result).toMatchObject({
				isError: true,
				output: {
					error: "too_large",
					message: `The response body exceeds ${paper.byteLength - 1} bytes`,
				},
			});
		}
	});

	it.each(["application/pdf", "application/octet-stream"])(
		"extracts and truncates a cached %s response again",
		async (contentType) => {
			const fetch = routes({ [url]: pdf(paper, contentType) });
			const ctx = testToolContext({ fetch });
			const first = await run(ctx, url);
			expect(cacheEntries(ctx).get(url)).toMatchObject({ contentType });

			const second = await run(ctx, url);
			expect(second.output).toEqual({
				...asObject(first.output),
				cached: true,
			});
			expect(second.body).toEqual(first.body);

			const truncated = await run(ctx, url, { maxChars: 14 });
			expect(fetch).toHaveBeenCalledTimes(1);
			expect(truncated.output).toMatchObject({
				pageCount: 2,
				totalChars: paperText.length,
				truncated: true,
				cached: true,
			});
			expect(bodyText(ctx, truncated)).toBe(
				`--- Page 1 ---\n\n[Truncated at character 14 of ${paperText.length}. To read the rest, call web_fetch again with the same url and offset: 14.]`,
			);
			expect(truncated.raw).toEqual(first.raw);
		},
	);

	it("rethrows the reason of the call's signal when aborted while extracting", async () => {
		// Loaded beforehand so that the abort lands in the extraction rather
		// than in the first import of the module.
		await import("../../pdf.ts");
		const controller = new AbortController();
		const reason = new Error("stopped");
		const many = pdfBytes({
			pages: Array.from({ length: 500 }, (_, i) => [`Page ${i + 1}`]),
		});
		const ctx = testToolContext({
			signal: controller.signal,
			fetch: routes({ [url]: pdf(many) }),
		});
		const saveBlob = ctx.saveBlob;
		// The raw body is saved right before the extraction starts.
		ctx.saveBlob = (data, mediaType) => {
			if (mediaType === "application/pdf") {
				setTimeout(() => controller.abort(reason), 0);
			}
			return saveBlob(data, mediaType);
		};
		await expect(run(ctx, url)).rejects.toBe(reason);
	});
});
