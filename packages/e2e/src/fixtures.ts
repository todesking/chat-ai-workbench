import type { Config } from "@caw/core";
import { test as base } from "@playwright/test";
import { type ApiClient, apiClient } from "./api.ts";
import { FakeLlm } from "./fake-llm.ts";
import { e2eConfig, startTestServer, type TestServer } from "./server.ts";

export type E2eFixtures = {
	// Builds config.json from the fake LLM's base URL; override with
	// `test.use({ serverConfig })`.
	serverConfig: (llmURL: string) => Config;
	llm: FakeLlm;
	server: TestServer;
	api: ApiClient;
};

// Each test gets its own fake LLM and app server (fresh data directory);
// `baseURL` points at the server, so `page.goto("/")` opens the app.
export const test = base.extend<E2eFixtures>({
	// Playwright requires an object pattern as the fixture's first parameter.
	// biome-ignore lint/correctness/noEmptyPattern: see above
	serverConfig: [async ({}, use) => use(e2eConfig), { option: true }],
	// biome-ignore lint/correctness/noEmptyPattern: see above
	llm: async ({}, use) => {
		const llm = await FakeLlm.start();
		await use(llm);
		await llm.close();
	},
	server: async ({ llm, serverConfig }, use) => {
		const server = await startTestServer(serverConfig(llm.url));
		await use(server);
		await server.close();
	},
	api: async ({ server }, use) => {
		await use(apiClient(server.url));
	},
	baseURL: async ({ server }, use) => {
		await use(server.url);
	},
});

export { expect } from "@playwright/test";
