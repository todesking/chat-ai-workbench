import { createToolRegistry } from "./registry.ts";
import { webFetchTool } from "./web-fetch/web-fetch.ts";

// The tools available to generations.
export const defaultToolRegistry = createToolRegistry([webFetchTool]);
