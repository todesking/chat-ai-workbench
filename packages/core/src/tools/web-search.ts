import * as z from "zod";
import type { HostedTool } from "./types.ts";

export const WEB_SEARCH_TOOL_NAME = "web_search";

// The domains of an `allowedDomains` or `blockedDomains` option.
export function splitDomains(value: string | undefined): string[] {
	return (value ?? "").split(/[\s,]+/).filter((domain) => domain !== "");
}

function isTimeZone(value: string): boolean {
	// Intl also takes offsets such as "+09:00".
	if (!/^[A-Za-z]/.test(value)) return false;
	try {
		new Intl.DateTimeFormat("en", { timeZone: value });
		return true;
	} catch {
		return false;
	}
}

function domainsSchema(description: string) {
	return z
		.string()
		.refine((value) => splitDomains(value).every((d) => !d.includes("/")), {
			message: "Must be domains without http://, https:// or a path",
		})
		.optional()
		.meta({ description });
}

// Flat, as the form for tool options takes no nested values.
export const WebSearchOptionsSchema = z.strictObject({
	searchContextSize: z.enum(["low", "medium", "high"]).optional().meta({
		description:
			"How much of the search results the model is given: more takes longer and uses more tokens",
	}),
	externalWebAccess: z.boolean().optional().meta({
		description:
			"Whether to fetch live pages; when false, only cached results are used",
	}),
	allowedDomains: domainsSchema(
		"The only domains to search, with their subdomains, separated by spaces or commas (e.g. example.com)",
	),
	blockedDomains: domainsSchema(
		"The domains to leave out, with their subdomains, separated by spaces or commas",
	),
	country: z
		.string()
		.regex(/^[A-Za-z]{2}$/, "Must be an ISO 3166-1 alpha-2 country code")
		.optional()
		.meta({
			description:
				"The user's country, for local results: an ISO 3166-1 alpha-2 code (e.g. JP)",
		}),
	timezone: z
		.string()
		.refine(isTimeZone, "Must be an IANA time zone")
		.optional()
		.meta({
			description:
				"The user's time zone, for local results: an IANA name (e.g. Asia/Tokyo)",
		}),
});

export const webSearchTool: HostedTool = {
	kind: "hosted",
	name: WEB_SEARCH_TOOL_NAME,
	description:
		"Search the web and open pages with OpenAI's own search, which OpenAI runs while the model writes its reply. The queries, the URLs found and the pages opened are recorded, but not the text the model read.",
	optionsSchema: WebSearchOptionsSchema,
};
