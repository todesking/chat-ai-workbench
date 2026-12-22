import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const SERVER = new URL("./index.ts", import.meta.url).href;
const TOKEN_COUNTER = new URL(
	"../../core/src/context/token-counter.ts",
	import.meta.url,
).href;

// Records the modules a fresh Node process resolves while importing the
// server, then while loading the token counter.
const SCRIPT = `
import { registerHooks } from "node:module";
const resolved = [];
registerHooks({
	resolve(specifier, context, next) {
		const result = next(specifier, context);
		resolved.push(result.url);
		return result;
	},
});
const tokenizer = () => resolved.filter((url) => url.includes("/gpt-tokenizer/")).length;
await import(${JSON.stringify(SERVER)});
const atStartup = tokenizer();
const { loadTokenCounter } = await import(${JSON.stringify(TOKEN_COUNTER)});
await loadTokenCounter();
console.log(JSON.stringify({ atStartup, afterLoad: tokenizer() }));
`;

describe("server imports", () => {
	it("does not load the tokenizer until token counts are asked for", async () => {
		const { stdout } = await promisify(execFile)(process.execPath, [
			"--input-type=module",
			"--eval",
			SCRIPT,
		]);
		const result = JSON.parse(stdout.trim().split("\n").at(-1) ?? "");
		expect(result.atStartup).toBe(0);
		expect(result.afterLoad).toBeGreaterThan(0);
	});
});
