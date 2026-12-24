import type { Config } from "@caw/shared";
import { test as base } from "@playwright/test";
import { type ApiClient, apiClient } from "./api.ts";
import { ChildServer } from "./child-server.ts";
import { FakeLlm } from "./fake-llm.ts";
import { e2eConfig, startTestServer, type TestServer } from "./server.ts";
import { TestSite } from "./test-site.ts";

export type E2eFixtures = {
	// Builds config.json from the fake LLM's base URL; override with
	// `test.use({ serverConfig })`.
	serverConfig: (llmURL: string) => Config;
	llm: FakeLlm;
	server: TestServer;
	api: ApiClient;
	site: TestSite;
};

// The single-process Chromium of the agent sandbox (see playwright.config.ts)
// crashes when it needs a second renderer, which the next test's context
// does, so there each test launches its own browser.
const sandboxBase = base.extend({
	context: async (
		{
			playwright,
			browserName,
			contextOptions,
			baseURL,
			viewport,
			userAgent,
			deviceScaleFactor,
			isMobile,
			hasTouch,
			permissions,
			locale,
			colorScheme,
		},
		use,
	) => {
		// Launched with the config's launch options.
		const browser = await playwright[browserName].launch();
		const context = await browser.newContext({
			...contextOptions,
			baseURL,
			viewport,
			userAgent,
			deviceScaleFactor,
			isMobile,
			hasTouch,
			permissions,
			locale,
			colorScheme,
		});
		await use(context);
		await browser.close();
	},
});

const browserBase = process.env.SANDBOX_RUNTIME === "1" ? sandboxBase : base;

// Each test gets its own fake LLM and app server (fresh data directory);
// `baseURL` points at the server, so `page.goto("/")` opens the app.
export const test = browserBase.extend<E2eFixtures>({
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
	// biome-ignore lint/correctness/noEmptyPattern: see above
	site: async ({}, use) => {
		const site = await TestSite.start();
		await use(site);
		await site.close();
	},
});

// Like `test`, but the app server runs in a child process (`childServer`),
// which the test can stop and start again; `api` and `baseURL` point at it
// (the `server` fixture is not used).
export const restartTest = test.extend<{ childServer: ChildServer }>({
	childServer: async ({ llm, serverConfig }, use) => {
		const server = await ChildServer.start(serverConfig(llm.url));
		await use(server);
		await server.close();
	},
	api: async ({ childServer }, use) => {
		await use(apiClient(childServer.url));
	},
	baseURL: async ({ childServer }, use) => {
		await use(childServer.url);
	},
});

// Replaces the server's config.json in the enclosing file or describe block.
// (A function given to `test.use` directly would be taken for a fixture.)
export function useServerConfig(build: (llmURL: string) => Config): void {
	// biome-ignore lint/correctness/noEmptyPattern: see the fixtures above
	test.use({ serverConfig: async ({}, use) => use(build) });
}

export { expect } from "@playwright/test";
