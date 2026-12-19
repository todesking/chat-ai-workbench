import { lazy } from "react";

// The editor, the preset diff and the details panel are only needed once
// opened.
export const LazyGenerationSettingsDialog = lazy(() =>
	import("./generation-settings-dialog.tsx").then((module) => ({
		default: module.GenerationSettingsDialog,
	})),
);

export const LazyPresetDiffDialog = lazy(() =>
	import("../chat/preset-diff-dialog.tsx").then((module) => ({
		default: module.PresetDiffDialog,
	})),
);

export const LazyGenerationDetailsSheet = lazy(() =>
	import("../chat/generation-details-sheet.tsx").then((module) => ({
		default: module.GenerationDetailsSheet,
	})),
);
