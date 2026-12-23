import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { lockDataDir } from "@caw/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as z from "zod";

const MAIN = fileURLToPath(new URL("./main.ts", import.meta.url));

let dataDir: string;
let child: ChildProcess | undefined;
let llm: Server | undefined;
const streams = new Set<ServerResponse>();

beforeEach(() => {
	dataDir = mkdtempSync(join(tmpdir(), "caw-main-"));
});

afterEach(async () => {
	if (child !== undefined && child.exitCode === null) {
		child.kill("SIGKILL");
		await exited(child);
	}
	child = undefined;
	for (const res of streams) res.destroy();
	streams.clear();
	if (llm !== undefined) {
		const server = llm;
		const closed = new Promise<void>((resolve) =>
			server.close(() => resolve()),
		);
		server.closeAllConnections();
		await closed;
	}
	llm = undefined;
	rmSync(dataDir, { recursive: true, force: true });
});

function exited(
	process: ChildProcess,
): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
	if (process.exitCode !== null || process.signalCode !== null) {
		return Promise.resolve({
			code: process.exitCode,
			signal: process.signalCode,
		});
	}
	return new Promise((resolve) => {
		process.once("exit", (code, signal) => resolve({ code, signal }));
	});
}

function withTimeout<T>(
	promise: Promise<T>,
	ms: number,
	what: string,
): Promise<T> {
	return new Promise((resolve, reject) => {
		const timer = setTimeout(
			() => reject(new Error(`Timed out waiting for ${what}`)),
			ms,
		);
		promise.then(
			(value) => {
				clearTimeout(timer);
				resolve(value);
			},
			(error: unknown) => {
				clearTimeout(timer);
				reject(error);
			},
		);
	});
}

// An OpenAI-compatible server that opens the SSE stream of every chat
// completion and then sends nothing more.
async function startStalledLlm(onRequest: () => void): Promise<string> {
	const server = createServer((req, res) => {
		req.resume();
		req.on("end", () => {
			if (!req.url?.endsWith("/chat/completions")) {
				res.writeHead(404).end();
				return;
			}
			streams.add(res);
			res.writeHead(200, {
				"content-type": "text/event-stream",
				"cache-control": "no-cache",
			});
			res.write(
				`data: ${JSON.stringify({
					id: "chatcmpl-stalled",
					object: "chat.completion.chunk",
					created: Math.floor(Date.now() / 1000),
					model: "stalled",
					choices: [
						{
							index: 0,
							delta: { role: "assistant", content: "Hel" },
							finish_reason: null,
						},
					],
				})}\n\n`,
			);
			onRequest();
		});
	});
	llm = server;
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => resolve());
	});
	const address = server.address();
	if (address === null || typeof address === "string") throw new Error();
	return `http://127.0.0.1:${address.port}/v1`;
}

// Starts main.ts and resolves with the URL it reports once listening.
function startMain(): Promise<string> {
	const started = spawn(
		process.execPath,
		[MAIN, "--data-dir", dataDir, "--port", "0"],
		{ stdio: ["ignore", "pipe", "pipe"] },
	);
	child = started;
	let output = "";
	return new Promise((resolve, reject) => {
		const onData = (data: Buffer) => {
			output += data.toString();
			const match = /Server listening on (http:\/\/\S+)/.exec(output);
			if (match?.[1] !== undefined) resolve(match[1]);
		};
		started.stdout?.on("data", onData);
		started.stderr?.on("data", onData);
		// "close" comes once all the output has been read.
		started.once("close", (code) =>
			reject(new Error(`main.ts exited with ${code}:\n${output}`)),
		);
	});
}

describe("main", () => {
	it("exits promptly on SIGINT while a reply is being generated", async () => {
		let requested: () => void = () => {};
		const llmRequested = new Promise<void>((resolve) => {
			requested = resolve;
		});
		const baseURL = await startStalledLlm(() => requested());
		writeFileSync(
			join(dataDir, "config.json"),
			JSON.stringify({
				providers: { fake: { type: "openai-compatible", baseURL } },
				presets: [
					{
						id: "p",
						name: "P",
						settings: { provider: "fake", model: "stalled" },
					},
				],
				defaultPresetId: "p",
			}),
		);
		const url = await withTimeout(startMain(), 15_000, "main.ts to start");

		const created = await fetch(`${url}/api/conversations`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ title: "Chat" }),
		});
		expect(created.status).toBe(201);
		const { id } = z.object({ id: z.string() }).parse(await created.json());
		const posted = await fetch(`${url}/api/conversations/${id}/messages`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				parentId: null,
				message: { role: "user", content: [{ type: "text", text: "Hi" }] },
				generate: {},
			}),
		});
		expect(posted.status).toBe(201);
		await withTimeout(llmRequested, 5_000, "the LLM request");

		const running = child;
		if (running === undefined) throw new Error("main.ts is not running");
		const exit = exited(running);
		running.kill("SIGINT");
		expect(await withTimeout(exit, 5_000, "main.ts to exit")).toEqual({
			code: 0,
			signal: null,
		});
	}, 30_000);

	it("exits with a readable message when the data directory is in use", async () => {
		const lock = lockDataDir(dataDir);
		try {
			await expect(
				withTimeout(startMain(), 15_000, "main.ts to exit"),
			).rejects.toThrow(
				`main.ts exited with 1:\nAnother server is already using the data directory ${dataDir}\n`,
			);
		} finally {
			lock.release();
		}
	}, 30_000);
});
