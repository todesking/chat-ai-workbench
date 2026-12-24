import type { JsonObject } from "@caw/shared";
import type { ProviderCallSettings } from "./driver.ts";

// Without a threshold, a `contextManagement` among the options stays.
export function withCompaction(
	options: JsonObject,
	{ compactThreshold }: ProviderCallSettings,
): JsonObject {
	return compactThreshold === undefined
		? options
		: {
				...options,
				contextManagement: [{ type: "compaction", compactThreshold }],
			};
}
