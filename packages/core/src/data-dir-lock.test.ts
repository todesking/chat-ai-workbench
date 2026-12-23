import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DataDirInUseError, lockDataDir } from "./data-dir-lock.ts";

let dataDir: string;

beforeEach(() => {
	dataDir = mkdtempSync(join(tmpdir(), "caw-lock-"));
});

afterEach(() => {
	rmSync(dataDir, { recursive: true, force: true });
});

function expectInUse(): void {
	let caught: unknown;
	try {
		lockDataDir(dataDir).release();
	} catch (error) {
		caught = error;
	}
	expect(caught).toBeInstanceOf(DataDirInUseError);
	expect(caught).toMatchObject({ message: expect.stringContaining(dataDir) });
}

describe("lockDataDir", () => {
	it("refuses a second lock until the first is released", () => {
		const lock = lockDataDir(dataDir);
		expectInUse();
		lock.release();

		const next = lockDataDir(dataDir);
		// Releasing again does not affect the next holder.
		lock.release();
		expectInUse();
		next.release();
	});

	it("is held against other processes and freed when its holder is killed", async () => {
		const module = new URL("./data-dir-lock.ts", import.meta.url).href;
		const child = spawn(
			process.execPath,
			[
				"--input-type=module",
				"--eval",
				`import { lockDataDir } from ${JSON.stringify(module)};
				globalThis.lock = lockDataDir(${JSON.stringify(dataDir)});
				console.log("locked");
				setInterval(() => {}, 1000);`,
			],
			{ stdio: ["ignore", "pipe", "inherit"] },
		);
		const exited = once(child, "exit");
		try {
			await Promise.race([
				once(child.stdout, "data"),
				exited.then(() => Promise.reject(new Error("The child exited"))),
			]);
			expectInUse();
		} finally {
			child.kill("SIGKILL");
			await exited;
		}
		lockDataDir(dataDir).release();
	});
});
