import { lazy } from "react";

// The settings editor is only needed once opened.
export const LazyGenerationSettingsDialog = lazy(() =>
	import("./generation-settings-dialog.tsx").then((module) => ({
		default: module.GenerationSettingsDialog,
	})),
);
