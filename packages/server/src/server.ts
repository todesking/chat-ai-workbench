import { existsSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import {
	AppEventBus,
	ChatGptAuth,
	ConfigStore,
	consoleLogger,
	GenerationRunner,
	type GenerationRunnerOptions,
	type Logger,
	openDatabase,
	Providers,
	recoverInterruptedGenerations,
	resolveDataPaths,
	serverPort,
} from "@caw/core";
import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";

export const HOSTNAME = "127.0.0.1";

const CLOSE_GRACE_MS = 100;

export const DEFAULT_WEB_ROOT = fileURLToPath(
	new URL("../../web/dist", import.meta.url),
);

export type StartServerOptions = {
	dataDir?: string;
	// Takes precedence over config.json's server.port (default 8787).
	port?: number;
	webRoot?: string | null;
	env?: Record<string, string | undefined>;
	logger?: Logger;
	// Not settable from the CLI or the environment: `toolFetch` replaces the
	// fetch that refuses local destinations (E2E tests use it).
	runner?: Pick<
		GenerationRunnerOptions,
		"streamLlm" | "adapterOptions" | "toolFetch"
	>;
};

export type RunningServer = {
	port: number;
	url: string;
	dataDir: string;
	close(): Promise<void>;
};

// Loads the config, migrates the database, recovers interrupted generations,
// deletes unused blobs and listens on 127.0.0.1.
export async function startServer(
	options: StartServerOptions = {},
): Promise<RunningServer> {
	const logger = options.logger ?? consoleLogger;
	const pathOptions = { dataDir: options.dataDir, env: options.env };
	const events = new AppEventBus({ logger });
	const chatgptAuth = new ChatGptAuth({
		path: resolveDataPaths(pathOptions).chatgptAuthPath,
		events,
		logger,
	});
	const config = ConfigStore.open({ ...pathOptions, logger });
	config.subscribe(() => events.publish({ type: "config" }));
	const loadError = config.getLoadError();
	if (loadError !== null) logger.warn(loadError.message);
	let providers: Providers;
	let database: ReturnType<typeof openDatabase>;
	try {
		providers = new Providers({
			config,
			chatgptAuth,
			events,
			env: options.env,
			logger,
		});
		database = openDatabase({ dataDir: config.paths.dataDir });
	} catch (error) {
		config.close();
		throw error;
	}
	const { db } = database;
	recoverInterruptedGenerations(db);
	const runner = new GenerationRunner({
		db,
		config,
		providers,
		events,
		logger,
		...options.runner,
	});
	// Blobs left by conversations purged before a crash, or by generations it
	// cut off. Nothing runs yet, so this is done before listening.
	await runner.deleteUnusedBlobs();
	let listeningPort = options.port ?? serverPort(config.getConfig());
	let webRoot =
		options.webRoot === null
			? undefined
			: (options.webRoot ?? DEFAULT_WEB_ROOT);
	if (webRoot !== undefined && !existsSync(webRoot)) {
		logger.warn(
			`Web app not found at ${webRoot} (run \`pnpm --filter @caw/web build\`); serving the API only`,
		);
		webRoot = undefined;
	}
	const app = createApp({
		db,
		config,
		providers,
		runner,
		chatgptAuth,
		events,
		backup: database.backup,
		logger,
		port: () => listeningPort,
		...(webRoot === undefined ? {} : { webRoot }),
	});
	const release = () => {
		database.close();
		config.close();
	};
	let server: ReturnType<typeof serve>;
	try {
		server = await new Promise<ReturnType<typeof serve>>((resolve, reject) => {
			const s = serve(
				{ fetch: app.fetch, port: listeningPort, hostname: HOSTNAME },
				() => resolve(s),
			);
			s.once("error", reject);
		});
	} catch (error) {
		await runner.close();
		release();
		throw error;
	}
	const address = server.address();
	if (address !== null && typeof address === "object") {
		listeningPort = (address satisfies AddressInfo).port;
	}
	return {
		port: listeningPort,
		url: `http://${HOSTNAME}:${listeningPort}`,
		dataDir: config.paths.dataDir,
		async close() {
			// Aborting the generations ends their event streams.
			await runner.close();
			events.close();
			await new Promise<void>((resolve) => {
				// The ended streams get a moment to reach their clients: the dev
				// server's proxy does not pass on a connection that is cut.
				const cut = setTimeout(() => {
					if ("closeAllConnections" in server) server.closeAllConnections();
				}, CLOSE_GRACE_MS);
				server.close(() => {
					clearTimeout(cut);
					resolve();
				});
			});
			release();
		},
	};
}
