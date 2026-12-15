import { defineProject, mergeConfig } from "vitest/config";
import viteConfig from "./vite.config.ts";

export default mergeConfig(
	viteConfig,
	defineProject({
		test: {
			environment: "jsdom",
			setupFiles: ["./src/test-setup.ts"],
			// Tests render whole pages with lazy loads, and how long they take
			// varies a lot with the machine's load.
			testTimeout: 60_000,
			hookTimeout: 60_000,
		},
	}),
);
