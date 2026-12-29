import { defineProject } from "vitest/config";

export default defineProject({
	test: {
		// Tests work on real databases, files and processes, which can take far
		// longer than the default limits on a slow machine.
		testTimeout: 15_000,
		hookTimeout: 15_000,
	},
});
