import { defineConfig } from "@playwright/test";
import e2eConfig from "./playwright.config.ts";

// The scenes of `pnpm visual`, launched like the E2E tests.
export default defineConfig(e2eConfig, {
	testDir: "visual",
	testMatch: "**/*.visual.ts",
	// Cleaned at the start of a run; the scene reporter writes the images and
	// their lists here.
	outputDir: "visual-results",
	reporter: [["list"], ["./src/scene-reporter.ts"]],
});
