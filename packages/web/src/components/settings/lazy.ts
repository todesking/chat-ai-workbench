import { lazy } from "react";

// The editor and the details panel are only needed once opened.
export const LazyGenerationSettingsDialog = lazy(() =>
	import("./generation-settings-dialog.tsx").then((module) => ({
		default: module.GenerationSettingsDialog,
	})),
);

export const LazyGenerationDetailsSheet = lazy(() =>
	import("../chat/generation-details-sheet.tsx").then((module) => ({
		default: module.GenerationDetailsSheet,
	})),
);

// Only needed once text is selected; keeps the conversation chunk small.
export const LazySelectionAsk = lazy(() =>
	import("../chat/selection-ask.tsx").then((module) => ({
		default: module.SelectionAsk,
	})),
);
