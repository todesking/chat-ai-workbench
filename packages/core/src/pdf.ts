import { getDocumentProxy } from "unpdf";

// Loaded lazily, like tools/web-fetch/article.ts. unpdf reads the CMaps and
// standard fonts from `pdfjs-dist`, which package.json pins to the version of
// pdf.js that unpdf bundles: update the two together.

export type ExtractedPdf = {
	title: string | null;
	byline?: string;
	publishedTime?: string;
	pageCount: number;
	text: string;
};

export type PdfExtractionError = {
	error: string;
	// no_text: the PDF could be read but has no text (it may be scanned).
	reason: "unreadable" | "no_text";
};

export type PdfExtraction = ExtractedPdf | PdfExtractionError;

type PdfDocument = Awaited<ReturnType<typeof getDocumentProxy>>;

// Rejects with the abort reason as soon as the signal aborts.
function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
	signal.throwIfAborted();
	return new Promise<T>((resolve, reject) => {
		const onAbort = () => reject(signal.reason);
		signal.addEventListener("abort", onAbort, { once: true });
		promise.then(resolve, reject).finally(() => {
			signal.removeEventListener("abort", onAbort);
		});
	});
}

function nonEmpty(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed === "" ? undefined : trimmed;
}

const PDF_DATE =
	/^D:(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?(?:([Zz])|([+-])(\d{2})'?(?:(\d{2})'?)?)?/;

// Converts a PDF date (`D:YYYYMMDDHHmmSSOHH'mm'`, everything after the year
// optional) to ISO 8601 in UTC. A date without a time zone is taken as UTC.
export function pdfDateToIso(value: string): string | undefined {
	const match = PDF_DATE.exec(value.trim());
	if (match === null) return undefined;
	const number = (index: number, fallback: number) => {
		const part = match[index];
		return part === undefined ? fallback : Number(part);
	};
	const year = number(1, 0);
	const month = number(2, 1);
	const day = number(3, 1);
	const hour = number(4, 0);
	const minute = number(5, 0);
	const second = number(6, 0);
	if (month < 1 || month > 12 || day < 1 || day > 31) return undefined;
	if (hour > 23 || minute > 59 || second > 59) return undefined;
	let offsetMinutes = 0;
	if (match[8] !== undefined) {
		const offsetHours = number(9, 0);
		const offsetMins = number(10, 0);
		if (offsetHours > 23 || offsetMins > 59) return undefined;
		offsetMinutes =
			(match[8] === "-" ? -1 : 1) * (offsetHours * 60 + offsetMins);
	}
	const time = Date.UTC(year, month - 1, day, hour, minute, second);
	const date = new Date(time - offsetMinutes * 60_000);
	// Rejects days past the end of the month.
	if (new Date(time).getUTCDate() !== day) return undefined;
	return date.toISOString();
}

async function pageText(pdf: PdfDocument, pageNumber: number): Promise<string> {
	const page = await pdf.getPage(pageNumber);
	try {
		const content = await page.getTextContent();
		let text = "";
		for (const item of content.items) {
			if (!("str" in item)) continue;
			text += item.str;
			if (item.hasEOL) text += "\n";
		}
		return text.trim();
	} finally {
		page.cleanup();
	}
}

function failure(error: unknown): PdfExtractionError {
	const name = error instanceof Error ? error.name : undefined;
	if (name === "PasswordException") {
		return { error: "The PDF is password-protected", reason: "unreadable" };
	}
	return { error: "The PDF could not be parsed", reason: "unreadable" };
}

// Extracts the text of every page of a PDF, with a `--- Page N ---` line
// before each. Checks `signal` between pages and destroys the document when
// done.
export async function extractPdf(
	bytes: Uint8Array,
	signal: AbortSignal,
): Promise<PdfExtraction> {
	signal.throwIfAborted();
	// pdf.js may transfer the buffer it is given; the bytes are also the
	// stored raw blob.
	// pdf.js 6 has no `isEvalSupported` option: it no longer compiles font
	// glyphs with `new Function` (CVE-2024-4367), so there is nothing to turn
	// off. Verbosity 0 keeps its warnings out of the server log.
	const loading = getDocumentProxy(bytes.slice(), { verbosity: 0 });
	let pdf: PdfDocument;
	try {
		pdf = await abortable(loading, signal);
	} catch (error) {
		loading.then(
			(document) => document.loadingTask.destroy(),
			() => {},
		);
		if (signal.aborted) throw signal.reason;
		return failure(error);
	}

	try {
		const pages: string[] = [];
		for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
			signal.throwIfAborted();
			pages.push(await abortable(pageText(pdf, pageNumber), signal));
		}
		if (pages.every((text) => text === "")) {
			return {
				error:
					"No text could be extracted from the PDF (it may contain only images)",
				reason: "no_text",
			};
		}
		const { info } = await abortable(pdf.getMetadata(), signal);
		const fields: Record<string, unknown> =
			typeof info === "object" && info !== null ? { ...info } : {};
		const result: ExtractedPdf = {
			title: nonEmpty(fields.Title) ?? null,
			pageCount: pdf.numPages,
			text: pages
				.map((text, i) => {
					const header = `--- Page ${i + 1} ---`;
					return text === "" ? header : `${header}\n${text}`;
				})
				.join("\n\n"),
		};
		const byline = nonEmpty(fields.Author);
		if (byline !== undefined) result.byline = byline;
		const creationDate = nonEmpty(fields.CreationDate);
		const publishedTime =
			creationDate === undefined ? undefined : pdfDateToIso(creationDate);
		if (publishedTime !== undefined) result.publishedTime = publishedTime;
		return result;
	} catch (error) {
		if (signal.aborted) throw signal.reason;
		return failure(error);
	} finally {
		await pdf.loadingTask.destroy();
	}
}
