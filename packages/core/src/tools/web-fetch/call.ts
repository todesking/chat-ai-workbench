import type { ToolContext } from "../types.ts";
import type { WebFetchLimits } from "./limits.ts";

// One call of the tool.
export type WebFetchCall = {
	url: string;
	offset: number;
	maxChars: number;
	// In seconds; 0 neither reads nor writes the cache.
	cacheMaxAge: number;
	limits: WebFetchLimits;
	ctx: ToolContext;
};
