import { existsSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import {
	AppEventBus,
	ChatGptAuth,
	ConfigStore,
	consoleLogger,
	createOperations,
	type DataDirLock,
	type DataPaths,
	ensureDataDirs,
	GenerationRunner,
	type GenerationRunnerOptions,
	type Logger,
	lockDataDir,
	type OpenedDatabase,
	openDatabase,
	Providers,
	recoverInterruptedGenerations,
	resolveDataPaths,
} from "@caw/core";
import { serverPort } from "@caw/shared";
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

// Locks the data directory (`DataDirInUseError` when another server uses it),
// loads the config, migrates the database, recovers interrupted generations,
// deletes unused blobs and listens on 127.0.0.1.
export async function startServer(
	options: StartServerOptions = {},
): Promise<RunningServer> {
	const paths = resolveDataPaths({
		dataDir: options.dataDir,
		env: options.env,
	});
	ensureDataDirs(paths);
	const lock = lockDataDir(paths.dataDir);
	const resources: Resources = { lock };
	try {
		return await startLocked(options, paths, resources);
	} catch (error) {
		await resources.runner?.close();
		release(resources);
		throw error;
	}
}

// What a server holds, filled in as it starts.
type Resources = {
	lock: DataDirLock;
	config?: ConfigStore;
	database?: OpenedDatabase;
	runner?: GenerationRunner;
};

// The lock goes last: another server may start as soon as it is released.
function release({ lock, config, database }: Resources): void {
	try {
		database?.close();
		config?.close();
	} finally {
		lock.release();
	}
}

async function startLocked(
	options: StartServerOptions,
	paths: DataPaths,
	resources: Resources,
): Promise<RunningServer> {
	const logger = options.logger ?? consoleLogger;
	const events = new AppEventBus({ logger });
	const chatgptAuth = new ChatGptAuth({
		path: paths.chatgptAuthPath,
		events,
		logger,
	});
	const config = ConfigStore.open({
		dataDir: paths.dataDir,
		env: options.env,
		logger,
	});
	resources.config = config;
	config.subscribe(() => events.publish({ type: "config" }));
	const loadError = config.getLoadError();
	if (loadError !== null) logger.warn(loadError.message);
	const providers = new Providers({
		config,
		chatgptAuth,
		events,
		env: options.env,
		logger,
	});
	const database = openDatabase({ dataDir: paths.dataDir });
	resources.database = database;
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
	resources.runner = runner;
	const { conversations, projects, unusedBlobs } = createOperations({
		db,
		config,
		events,
		runner,
		logger,
	});
	// Blobs left by conversations purged before a crash, or by generations it
	// cut off. Nothing runs yet, so this is done before listening.
	await unusedBlobs.delete();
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
		conversations,
		projects,
		chatgptAuth,
		events,
		backup: database.backup,
		logger,
		port: () => listeningPort,
		...(webRoot === undefined ? {} : { webRoot }),
	});
	const server = await new Promise<ReturnType<typeof serve>>(
		(resolve, reject) => {
			const s = serve(
				{ fetch: app.fetch, port: listeningPort, hostname: HOSTNAME },
				() => resolve(s),
			);
			s.once("error", reject);
		},
	);
	const address = server.address();
	if (address !== null && typeof address === "object") {
		listeningPort = (address satisfies AddressInfo).port;
	}
	return {
		port: listeningPort,
		url: `http://${HOSTNAME}:${listeningPort}`,
		dataDir: paths.dataDir,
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
			release(resources);
		},
	};
}
