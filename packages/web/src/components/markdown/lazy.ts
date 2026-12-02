import { lazy } from "react";

// For views outside the conversation page (tool bodies in the generation
// details), which should not load the renderer until it is needed.
export const LazyMarkdown = lazy(() =>
	import("./markdown.tsx").then((module) => ({ default: module.Markdown })),
);
