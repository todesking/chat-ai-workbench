import { openai } from "@ai-sdk/openai";
import {
	splitDomains,
	WEB_SEARCH_TOOL_NAME,
	WebSearchOptionsSchema,
} from "../../tools/web-search.ts";
import type { HostedToolFactory, ProviderDriver } from "./driver.ts";

const webSearch: HostedToolFactory = (value) => {
	const options = WebSearchOptionsSchema.parse(value);
	const { searchContextSize, externalWebAccess, country, timezone } = options;
	const allowedDomains = splitDomains(options.allowedDomains);
	const blockedDomains = splitDomains(options.blockedDomains);
	return openai.tools.webSearch({
		...(searchContextSize === undefined ? {} : { searchContextSize }),
		...(externalWebAccess === undefined ? {} : { externalWebAccess }),
		...(allowedDomains.length === 0 && blockedDomains.length === 0
			? {}
			: {
					filters: {
						...(allowedDomains.length === 0 ? {} : { allowedDomains }),
						...(blockedDomains.length === 0 ? {} : { blockedDomains }),
					},
				}),
		...(country === undefined && timezone === undefined
			? {}
			: {
					userLocation: {
						type: "approximate",
						...(country === undefined
							? {}
							: { country: country.toUpperCase() }),
						...(timezone === undefined ? {} : { timezone }),
					},
				}),
	});
};

// The hosted tools of the Responses API.
export const openaiHostedTools: NonNullable<ProviderDriver["hostedTools"]> = {
	[WEB_SEARCH_TOOL_NAME]: webSearch,
};
