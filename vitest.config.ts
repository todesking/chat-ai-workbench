import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		// packages/e2e holds Playwright tests (`pnpm e2e`).
		projects: ["packages/*", "!packages/e2e"],
	},
});
