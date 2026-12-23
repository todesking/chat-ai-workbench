import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ApiKeyResolver } from "./api-key.ts";

let tmp: string;

beforeEach(() => {
	tmp = mkdtempSync(join(tmpdir(), "caw-apikey-"));
});

afterEach(() => {
	rmSync(tmp, { recursive: true, force: true });
});

const counterScript = `
const fs = require("node:fs");
const path = process.argv[1];
const n = Number(fs.existsSync(path) ? fs.readFileSync(path, "utf8") : "0") + 1;
fs.writeFileSync(path, String(n));
console.log("  key-" + n + "  ");
`;

function counterCommand(path: string): string[] {
	return [process.execPath, "-e", counterScript, path];
}

function runs(path: string): number {
	return Number(readFileSync(path, "utf8"));
}

function resolver(
	options: { secrets?: Record<string, string>; timeoutMs?: number } = {},
) {
	const secrets = options.secrets ?? {};
	return new ApiKeyResolver({
		readSecret: (name) => secrets[name],
		env: { TEST_KEY: "env-key", EMPTY_KEY: "" },
		commandTimeoutMs: options.timeoutMs,
	});
}

describe("ApiKeyResolver", () => {
	it("allows providers without a key", async () => {
		expect(await resolver().resolve(undefined)).toBeUndefined();
	});

	it("resolves secrets", async () => {
		const r = resolver({ secrets: { main: "secret-key" } });
		expect(await r.resolve({ secret: "main" })).toBe("secret-key");
		await expect(r.resolve({ secret: "missing" })).rejects.toMatchObject({
			code: "secret-not-found",
		});
	});

	it("resolves environment variables", async () => {
		const r = resolver();
		expect(await r.resolve({ env: "TEST_KEY" })).toBe("env-key");
		await expect(r.resolve({ env: "EMPTY_KEY" })).rejects.toMatchObject({
			code: "env-not-set",
		});
		await expect(r.resolve({ env: "UNSET_KEY" })).rejects.toMatchObject({
			code: "env-not-set",
		});
	});

	it("runs commands without a shell, trims and caches the output", async () => {
		const counter = join(tmp, "count");
		const command = counterCommand(counter);
		const r = resolver();
		const [a, b] = await Promise.all([
			r.resolve({ command }),
			r.resolve({ command }),
		]);
		expect(a).toBe("key-1");
		expect(b).toBe("key-1");
		expect(await r.resolve({ command })).toBe("key-1");
		expect(runs(counter)).toBe(1);

		r.clearCommandCache(command);
		expect(await r.resolve({ command })).toBe("key-2");
		r.clearCommandCache();
		expect(await r.resolve({ command })).toBe("key-3");
		expect(runs(counter)).toBe(3);

		const literal = await r.resolve({
			command: [
				process.execPath,
				"-e",
				"console.log(process.argv[1])",
				"$HOME;|*",
			],
		});
		expect(literal).toBe("$HOME;|*");
	});

	it("reports failures and does not cache them", async () => {
		const r = resolver();
		const failing = [
			process.execPath,
			"-e",
			"process.stderr.write('boom'); process.exit(3)",
		];
		await expect(r.resolve({ command: failing })).rejects.toMatchObject({
			code: "command-failed",
			message: expect.stringContaining("boom"),
		});
		await expect(
			r.resolve({ command: [join(tmp, "does-not-exist")] }),
		).rejects.toMatchObject({ code: "command-failed" });
		await expect(
			r.resolve({ command: [process.execPath, "-e", "console.log('  ')"] }),
		).rejects.toMatchObject({ code: "command-empty-output" });

		const flaky = [
			process.execPath,
			"-e",
			`const fs = require("node:fs"); const p = process.argv[1];
			 if (!fs.existsSync(p)) { fs.writeFileSync(p, ""); process.exit(1); }
			 console.log("recovered");`,
			join(tmp, "flag"),
		];
		await expect(r.resolve({ command: flaky })).rejects.toMatchObject({
			code: "command-failed",
		});
		expect(await r.resolve({ command: flaky })).toBe("recovered");
	});

	it("trims whitespace around keys from every source", async () => {
		const r = new ApiKeyResolver({
			readSecret: () => " secret-key\r\n",
			env: { TEST_KEY: "\tenv-key\n", BLANK_KEY: " \n" },
		});
		expect(await r.resolve({ secret: "main" })).toBe("secret-key");
		expect(await r.resolve({ env: "TEST_KEY" })).toBe("env-key");
		await expect(r.resolve({ env: "BLANK_KEY" })).rejects.toMatchObject({
			code: "env-not-set",
		});
		const blank = new ApiKeyResolver({ readSecret: () => " \n" });
		await expect(blank.resolve({ secret: "main" })).rejects.toMatchObject({
			code: "secret-not-found",
		});
	});

	it("rejects keys that cannot be sent in a header without quoting them", async () => {
		const value = "sk-first\nsecond-memo";
		const r = new ApiKeyResolver({
			readSecret: () => value,
			env: { TEST_KEY: value },
		});
		const command = [
			process.execPath,
			"-e",
			"console.log(['sk', 'first\\nsecond', 'memo'].join('-'))",
		];
		for (const [source, origin] of [
			[{ secret: "main" }, 'secret "main"'],
			[{ env: "TEST_KEY" }, "environment variable TEST_KEY"],
			[{ command }, `command: ${command.join(" ")}`],
		] as const) {
			const error = await r.resolve(source).catch((e: unknown) => e);
			expect(error).toMatchObject({
				name: "ApiKeyError",
				code: "invalid-key",
				message: expect.stringContaining(origin),
			});
			expect(String(error)).not.toContain("sk-first");
			expect(String(error)).not.toContain("second-memo");
		}
		for (const bad of ["sk\tkey", "sk-\u00e9", "sk\u0000key"]) {
			const other = new ApiKeyResolver({ readSecret: () => bad });
			await expect(other.resolve({ secret: "main" })).rejects.toMatchObject({
				code: "invalid-key",
			});
		}
	});

	it("does not cache a command's invalid key", async () => {
		const command = [
			process.execPath,
			"-e",
			`const fs = require("node:fs"); const p = process.argv[1];
			 if (!fs.existsSync(p)) { fs.writeFileSync(p, ""); console.log("key\\nmemo"); }
			 else console.log("key");`,
			join(tmp, "flag"),
		];
		const r = resolver();
		await expect(r.resolve({ command })).rejects.toMatchObject({
			code: "invalid-key",
		});
		expect(await r.resolve({ command })).toBe("key");
	});

	it("times out long-running commands", async () => {
		const r = resolver({ timeoutMs: 200 });
		await expect(
			r.resolve({
				command: [process.execPath, "-e", "setTimeout(() => {}, 10000)"],
			}),
		).rejects.toMatchObject({ code: "command-timeout" });
	});
});
