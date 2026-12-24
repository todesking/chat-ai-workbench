import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveDataPaths } from "@caw/core";
import { startServer } from "@caw/server";
import type { Config } from "@caw/shared";
import { createSiteToolFetch, type ToolAnswers } from "./tool-fetch.ts";

export const WEB_ROOT = fileURLToPath(
	new URL("../../web/dist", import.meta.url),
);

export const PROVIDER = "fake";
export const MODEL = "fake-model";
export const DEFAULT_PRESET_ID = "e2e-default";

export type TestServer = {
	url: string;
	dataDir: string;
	// config.json in the data directory.
	configPath: string;
	warnings: string[];
	// Answers of the services tools call, such as Kagi, by URL.
	toolAnswers: ToolAnswers;
	close(): Promise<void>;
};

// A config with an openai-compatible provider pointing at the fake LLM and
// a default preset using it.
export function e2eConfig(llmURL: string): Config {
	return {
		providers: { [PROVIDER]: { type: "openai-compatible", baseURL: llmURL } },
		presets: [
			{
				id: DEFAULT_PRESET_ID,
				name: "Fake",
				settings: { provider: PROVIDER, model: MODEL },
			},
		],
		defaultPresetId: DEFAULT_PRESET_ID,
	};
}

export function configJson(config: Config): string {
	return `${JSON.stringify(config, null, "\t")}\n`;
}

export function checkWebBuilt(): void {
	if (!existsSync(join(WEB_ROOT, "index.html"))) {
		throw new Error(
			`The web app is not built (${WEB_ROOT}); run \`pnpm --filter @caw/web build\` first`,
		);
	}
}

// Starts the app server on a free port with a fresh data directory and the
// built web app. Tools fetch through `createSiteToolFetch`.
export async function startTestServer(config: Config): Promise<TestServer> {
	checkWebBuilt();
	const dataDir = mkdtempSync(join(tmpdir(), "caw-e2e-"));
	const warnings: string[] = [];
	const { configPath } = resolveDataPaths({ dataDir, env: {} });
	const toolAnswers: ToolAnswers = new Map();
	const toolFetch = createSiteToolFetch(toolAnswers);
	try {
		writeFileSync(configPath, configJson(config));
		const server = await startServer({
			dataDir,
			port: 0,
			webRoot: WEB_ROOT,
			env: {},
			logger: { warn: (message) => warnings.push(message) },
			runner: { toolFetch: toolFetch.fetch },
		});
		return {
			url: server.url,
			dataDir,
			configPath,
			warnings,
			toolAnswers,
			async close() {
				await server.close();
				await toolFetch.close();
				rmSync(dataDir, { recursive: true, force: true });
			},
		};
	} catch (error) {
		await toolFetch.close();
		rmSync(dataDir, { recursive: true, force: true });
		throw error;
	}
}
