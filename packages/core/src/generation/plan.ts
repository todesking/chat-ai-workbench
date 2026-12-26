import type {
	ContentPart,
	GenerationSettings,
	PrefetchUrls,
} from "@caw/shared";
import { WEB_FETCH_TOOL_NAME } from "../tools/web-fetch/limits.ts";

// How a generation runs, as far as it depends on what the generation is for.
export type GenerationPlan = {
	// Needs web_fetch in `tools`; undefined: no prefetch.
	prefetch: PrefetchUrls | undefined;
	// The settings of the tools to enable, without the project document tools.
	tools: GenerationSettings["tools"];
	// Whether to keep the provider from compacting the history.
	disableCompaction: boolean;
	usesProjectContext: boolean;
	// Undefined: old tool results are sent whatever their size.
	elideToolResultsThreshold: number | undefined;
	// Called when the generation completed, in the transaction that saves its
	// output.
	saveResult?: (parts: readonly ContentPart[]) => void;
};

export function replyPlan(settings: GenerationSettings): GenerationPlan {
	const prefetch = settings.prefetchUrls;
	return {
		prefetch,
		tools: withPrefetchTool(settings.tools, prefetch),
		disableCompaction: false,
		usesProjectContext: true,
		elideToolResultsThreshold: settings.elideToolResultsThreshold,
	};
}

// The prefetch needs web_fetch, which the model may then call too.
function withPrefetchTool(
	tools: GenerationSettings["tools"],
	prefetch: PrefetchUrls | undefined,
): GenerationSettings["tools"] {
	if (
		prefetch === undefined ||
		(tools !== undefined && Object.hasOwn(tools, WEB_FETCH_TOOL_NAME))
	) {
		return tools;
	}
	return { ...tools, [WEB_FETCH_TOOL_NAME]: {} };
}
