import { kagiSearchTool } from "./kagi-search/kagi-search.ts";
import { createToolRegistry } from "./registry.ts";
import { webFetchTool } from "./web-fetch/web-fetch.ts";
import { webSearchTool } from "./web-search.ts";

// The tools available to generations.
export const defaultToolRegistry = createToolRegistry([
	webFetchTool,
	kagiSearchTool,
	webSearchTool,
]);
