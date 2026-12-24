import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveDataPaths } from "@caw/core";
import type { Config } from "@caw/shared";
import { checkWebBuilt, configJson } from "./server.ts";

const LAUNCHER = fileURLToPath(new URL("./launch-server.ts", import.meta.url));
const START_TIMEOUT_MS = 20_000;

function exited(child: ChildProcess): Promise<void> {
	if (child.exitCode !== null || child.signalCode !== null) {
		return Promise.resolve();
	}
	return new Promise((resolve) => child.once("exit", () => resolve()));
}

// The app server in a child process (`launch-server.ts`), which a test can
// stop (killed or shut down) and start again on the same port with the same
// data directory, so a page left open reconnects to it.
export class ChildServer {
	readonly dataDir: string;
	// config.json in the data directory.
	readonly configPath: string;
	// Everything the server printed, for failure messages.
	output = "";
	#port = 0;
	#child: ChildProcess | undefined;

	private constructor(dataDir: string, configPath: string) {
		this.dataDir = dataDir;
		this.configPath = configPath;
	}

	static async start(config: Config): Promise<ChildServer> {
		checkWebBuilt();
		const dataDir = mkdtempSync(join(tmpdir(), "caw-e2e-child-"));
		const { configPath } = resolveDataPaths({ dataDir, env: {} });
		const server = new ChildServer(dataDir, configPath);
		try {
			writeFileSync(configPath, configJson(config));
			await server.start();
			return server;
		} catch (error) {
			await server.close();
			throw error;
		}
	}

	get url(): string {
		if (this.#port === 0) throw new Error("The server has not started");
		return `http://127.0.0.1:${this.#port}`;
	}

	// Starts the server (on the port it had before, if any) and resolves once
	// it listens.
	async start(): Promise<void> {
		if (this.#child !== undefined) throw new Error("Already running");
		const child = spawn(
			process.execPath,
			[LAUNCHER, "--data-dir", this.dataDir, "--port", String(this.#port)],
			{ stdio: ["ignore", "pipe", "pipe"] },
		);
		this.#child = child;
		const url = await new Promise<string>((resolve, reject) => {
			const timer = setTimeout(() => {
				reject(new Error(`The server did not start:\n${this.output}`));
			}, START_TIMEOUT_MS);
			const onData = (data: Buffer) => {
				this.output += data.toString();
				const match = /Server listening on (http:\/\/\S+)/.exec(this.output);
				if (match?.[1] !== undefined) {
					clearTimeout(timer);
					resolve(match[1]);
				}
			};
			child.stdout?.on("data", onData);
			child.stderr?.on("data", onData);
			child.once("exit", (code, signal) => {
				clearTimeout(timer);
				reject(
					new Error(
						`The server exited (${code ?? signal}) before listening:\n${this.output}`,
					),
				);
			});
		}).catch(async (error: unknown) => {
			await this.stop();
			throw error;
		});
		this.#port = Number(new URL(url).port);
	}

	// Stops the server: SIGKILL as in a crash, SIGTERM to shut it down
	// (aborting running generations, as on Ctrl-C).
	async stop(signal: "SIGKILL" | "SIGTERM" = "SIGKILL"): Promise<void> {
		const child = this.#child;
		if (child === undefined) return;
		this.#child = undefined;
		const exit = exited(child);
		child.kill(signal);
		await exit;
	}

	async close(): Promise<void> {
		await this.stop();
		rmSync(this.dataDir, { recursive: true, force: true });
	}
}
