import { lazy } from "react";

// The preset diff and the panels of generations are only needed once opened.
export const LazyPresetDiffDialog = lazy(() =>
	import("./composer/preset-diff-dialog.tsx").then((module) => ({
		default: module.PresetDiffDialog,
	})),
);

export const LazyGenerationDetailsSheet = lazy(() =>
	import("./generation-details-sheet.tsx").then((module) => ({
		default: module.GenerationDetailsSheet,
	})),
);

export const LazyGenerationsSheet = lazy(() =>
	import("./generations-sheet.tsx").then((module) => ({
		default: module.GenerationsSheet,
	})),
);
