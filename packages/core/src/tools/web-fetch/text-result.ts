import type {
	JsonObject,
	JsonValue,
	ToolResultBlob,
	ToolResultSource,
} from "@caw/shared";
import { countCodePoints, textRange } from "../../text-range.ts";
import { invalidOffsetMessage, withPartNotes } from "../partial-text.ts";
import { parsePublishedAt, withMarkerLine } from "../sources.ts";
import { saveTextBlob } from "../text-blob.ts";
import type { ToolResult } from "../types.ts";
import type { WebFetchCall } from "./call.ts";
import { failureResult, WebFetchFailure } from "./errors.ts";
import { type ExtractedBody, extractBody } from "./extract-body.ts";
import type { KagiExtractPage } from "./kagi-extract.ts";
import { WEB_FETCH_TOOL_NAME } from "./limits.ts";
import type { PageResponse } from "./page.ts";

type TextSource = {
	// Where the page was in the end.
	url: string;
	// The HTTP status of a directly fetched page.
	status?: number;
	raw: ToolResultBlob;
	fetchedAt: string;
	cached: boolean;
};

function nonEmptyString(value: JsonValue | undefined): string | undefined {
	return typeof value === "string" && value !== "" ? value : undefined;
}

function citableSource(
	sourceId: string,
	url: string,
	output: JsonObject,
): ToolResultSource {
	const title = nonEmptyString(output.title);
	const attribution = nonEmptyString(output.siteName);
	const publishedAt = parsePublishedAt(nonEmptyString(output.publishedTime));
	return {
		sourceId,
		url,
		...(title === undefined ? {} : { title }),
		...(attribution === undefined ? {} : { attribution }),
		...(publishedAt === undefined ? {} : { publishedAt }),
	};
}

// Cuts the text at the call's `offset` and `maxChars`, with notes on where it
// continues, and completes `output`. `failureOutput` goes into an invalid
// offset error.
async function textResult(
	{ offset, maxChars, ctx }: WebFetchCall,
	output: JsonObject,
	body: ExtractedBody,
	source: TextSource,
	failureOutput: JsonObject = {},
): Promise<ToolResult> {
	const { text, mediaType } = body;
	const { raw, status } = source;
	const totalChars = countCodePoints(text);
	const offsetError = invalidOffsetMessage(offset, totalChars);
	if (offsetError !== undefined) {
		throw new WebFetchFailure("invalid_offset", offsetError, {
			status,
			raw,
			output: { totalChars, ...failureOutput },
		});
	}
	const range = textRange(text, offset, maxChars);
	const { nextOffset } = range;
	const bodyText = withPartNotes(
		range,
		offset,
		totalChars,
		WEB_FETCH_TOOL_NAME,
		"url",
	);
	const sourceId = ctx.sourceId("url", 0);
	const blob = await saveTextBlob(
		ctx,
		withMarkerLine(sourceId, bodyText),
		mediaType,
	);
	Object.assign(output, {
		fetchedAt: source.fetchedAt,
		totalChars,
		offset,
		nextOffset,
		truncated: nextOffset !== null,
		cached: source.cached,
	});
	return {
		output,
		body: blob,
		raw,
		sources: [citableSource(sourceId, source.url, output)],
	};
}

export async function pageResult(
	call: WebFetchCall,
	page: PageResponse,
	signal: AbortSignal,
): Promise<ToolResult> {
	const { finalUrl, status } = page;
	const output: JsonObject = {
		url: call.url,
		finalUrl,
		status,
		title: null,
		source: "direct",
	};
	const body = await extractBody(page, output, signal);
	return textResult(call, output, body, { ...page, url: finalUrl });
}

export async function kagiExtractResult(
	call: WebFetchCall,
	page: KagiExtractPage,
	fallbackFrom: JsonObject,
): Promise<ToolResult> {
	const output: JsonObject = {
		url: call.url,
		finalUrl: page.url,
		status: null,
		title: null,
		source: "kagi_extract",
		fallbackFrom,
	};
	try {
		return await textResult(
			call,
			output,
			{ text: page.markdown, mediaType: "text/markdown; charset=utf-8" },
			page,
			{ source: "kagi_extract", fallbackFrom },
		);
	} catch (error) {
		if (error instanceof WebFetchFailure) {
			return failureResult(call.url, error);
		}
		throw error;
	}
}
