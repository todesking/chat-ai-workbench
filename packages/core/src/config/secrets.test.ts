import {
	chmodSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SecretsFile, SecretsFileError } from "./secrets.ts";

let tmp: string;
let warnings: string[];
const logger = { warn: (message: string) => warnings.push(message) };

beforeEach(() => {
	tmp = mkdtempSync(join(tmpdir(), "caw-secrets-"));
	warnings = [];
});

afterEach(() => {
	rmSync(tmp, { recursive: true, force: true });
});

describe("SecretsFile", () => {
	it("creates the file with mode 600", () => {
		const path = join(tmp, "secrets.json");
		new SecretsFile(path, logger).ensure();
		expect(statSync(path).mode & 0o777).toBe(0o600);
		expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({});
		expect(warnings).toEqual([]);
	});

	it("stores, lists and deletes secrets", () => {
		const path = join(tmp, "secrets.json");
		const secrets = new SecretsFile(path, logger);
		secrets.set("a", "1");
		secrets.set("b", "2");
		expect(statSync(path).mode & 0o777).toBe(0o600);
		expect(secrets.has("a")).toBe(true);
		expect(secrets.has("toString")).toBe(false);
		expect(secrets.names()).toEqual(["a", "b"]);
		expect(secrets.get("b")).toBe("2");
		expect(secrets.delete("a")).toBe(true);
		expect(secrets.delete("a")).toBe(false);
		expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ b: "2" });
		expect(readFileSync(path, "utf8")).toBe('{\n  "b": "2"\n}\n');
		expect(() => secrets.set("", "x")).toThrow(SecretsFileError);
	});

	it("warns once when the file is readable by others and restores 600 on write", () => {
		const path = join(tmp, "secrets.json");
		writeFileSync(path, '{"a":"1"}');
		chmodSync(path, 0o644);
		const secrets = new SecretsFile(path, logger);
		expect(secrets.has("a")).toBe(true);
		expect(secrets.has("a")).toBe(true);
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain("644");
		secrets.set("b", "2");
		expect(statSync(path).mode & 0o777).toBe(0o600);
	});

	it("rejects invalid content without overwriting it", () => {
		const path = join(tmp, "secrets.json");
		writeFileSync(path, '{"a": 1}', { mode: 0o600 });
		const secrets = new SecretsFile(path, logger);
		expect(() => secrets.has("a")).toThrow(SecretsFileError);
		expect(() => secrets.set("b", "2")).toThrow(SecretsFileError);
		expect(readFileSync(path, "utf8")).toBe('{"a": 1}');
		writeFileSync(path, "{");
		expect(() => secrets.names()).toThrow(SecretsFileError);
	});

	it("does not quote the file's content in parse errors", () => {
		const path = join(tmp, "secrets.json");
		writeFileSync(path, `{"openai": 'sk-proj-SECRETabcdef123456'}`, {
			mode: 0o600,
		});
		const secrets = new SecretsFile(path, logger);
		let thrown: unknown;
		try {
			secrets.get("openai");
		} catch (error) {
			thrown = error;
		}
		expect(thrown).toBeInstanceOf(SecretsFileError);
		expect(String(thrown)).toContain(path);
		expect(String(thrown)).not.toMatch(/sk-|SECRET/);
	});
});
