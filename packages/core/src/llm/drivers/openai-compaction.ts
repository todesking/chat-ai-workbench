import type { JsonObject } from "@caw/shared";
import type { ProviderCallSettings } from "./driver.ts";

// Without a threshold, a `contextManagement` among the options stays.
export function withCompaction(
	options: JsonObject,
	{ compactThreshold, disableCompaction }: ProviderCallSettings,
): JsonObject {
	if (disableCompaction) {
		const { contextManagement: _, ...rest } = options;
		return rest;
	}
	return compactThreshold === undefined
		? options
		: {
				...options,
				contextManagement: [{ type: "compaction", compactThreshold }],
			};
}
