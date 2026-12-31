import { citeMarker, type JsonObject } from "@caw/shared";
import { vi } from "vitest";
import { createToolRegistry } from "../registry.ts";
import type { TestToolContext } from "../test-helpers.ts";
import type { ToolFetch, ToolFetchInit, ToolResult } from "../types.ts";
import { DEFAULT_WEB_FETCH_LIMITS, type WebFetchLimits } from "./limits.ts";
import { createWebFetchTool } from "./web-fetch.ts";

export type Route = (init: ToolFetchInit) => Response | Promise<Response>;

export function routes(table: Record<string, Route>) {
	return vi.fn<ToolFetch>(async (url, init) => {
		const route = table[url];
		if (route === undefined) throw new Error(`Unexpected fetch: ${url}`);
		return route(init);
	});
}

export function html(
	body: string | Uint8Array<ArrayBuffer>,
	contentType = "text/html",
) {
	return () =>
		new Response(body, {
			status: 200,
			headers: { "content-type": contentType },
		});
}

export function redirect(location: string, status = 302) {
	return () => new Response(null, { status, headers: { location } });
}

export async function run(
	ctx: TestToolContext,
	url: string,
	options: JsonObject = {},
	limits: Partial<WebFetchLimits> = {},
	input: JsonObject = {},
): Promise<ToolResult> {
	const tool = createWebFetchTool({ ...DEFAULT_WEB_FETCH_LIMITS, ...limits });
	return createToolRegistry([tool]).execute(
		{ toolName: "web_fetch", input: { url, ...input } },
		{ web_fetch: options },
		ctx,
	);
}

export function asObject(value: unknown): JsonObject {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw new Error("Not an object");
	}
	return { ...value };
}

// The body without the line of the citation marker, which it must start with.
export function bodyText(ctx: TestToolContext, result: ToolResult): string {
	if (result.body === undefined) throw new Error("No body");
	const text = ctx.blobText(result.body.blobHash);
	const markerLine = `Citation Marker: ${citeMarker(["turn0url0"])}\n\n`;
	if (!text.startsWith(markerLine)) throw new Error("No citation marker");
	return text.slice(markerLine.length);
}

export function cacheEntries(ctx: TestToolContext) {
	return ctx.caches.get("web_fetch") ?? new Map();
}
