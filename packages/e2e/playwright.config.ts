import { defineConfig, devices } from "@playwright/test";

// The agent sandbox (Seatbelt) denies Chromium's Mach bootstrap_check_in,
// so the browser can only start there as a single process.
const inSandbox = process.env.SANDBOX_RUNTIME === "1";

export default defineConfig({
	testDir: "tests",
	testMatch: "**/*.spec.ts",
	fullyParallel: true,
	// The default (half the logical cores) loads the machine too much when unit
	// tests run at the same time.
	workers: 3,
	forbidOnly: process.env.CI !== undefined,
	reporter: "list",
	use: {
		trace: "retain-on-failure",
	},
	projects: [
		{
			name: "chromium",
			use: {
				...devices["Desktop Chrome"],
				...(inSandbox ? { launchOptions: { args: ["--single-process"] } } : {}),
			},
		},
	],
});
