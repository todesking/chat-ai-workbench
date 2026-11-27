import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ensureDataDirs, resolveDataPaths } from "./paths.ts";

let tmp: string;

beforeEach(() => {
	tmp = mkdtempSync(join(tmpdir(), "caw-paths-"));
});

afterEach(() => {
	rmSync(tmp, { recursive: true, force: true });
});

describe("resolveDataPaths", () => {
	it("prefers the dataDir option", () => {
		const paths = resolveDataPaths({
			dataDir: join(tmp, "arg"),
			env: { CAW_DATA_DIR: join(tmp, "env"), XDG_DATA_HOME: join(tmp, "xdg") },
			homeDir: join(tmp, "home"),
		});
		expect(paths).toEqual({
			dataDir: join(tmp, "arg"),
			configPath: join(tmp, "arg", "config.json"),
			secretsPath: join(tmp, "arg", "secrets.json"),
			chatgptAuthPath: join(tmp, "arg", "chatgpt-auth.json"),
			schemaPath: join(tmp, "arg", "config.schema.json"),
		});
	});

	it("falls back to CAW_DATA_DIR", () => {
		const paths = resolveDataPaths({
			env: { CAW_DATA_DIR: join(tmp, "env"), XDG_DATA_HOME: join(tmp, "xdg") },
			homeDir: join(tmp, "home"),
		});
		expect(paths.dataDir).toBe(join(tmp, "env"));
	});

	it("falls back to XDG_DATA_HOME", () => {
		const paths = resolveDataPaths({
			env: { CAW_DATA_DIR: "", XDG_DATA_HOME: join(tmp, "xdg") },
			homeDir: join(tmp, "home"),
		});
		expect(paths.dataDir).toBe(join(tmp, "xdg", "chat-ai-workbench"));
	});

	it("falls back to ~/.local/share", () => {
		const expected = join(tmp, "home", ".local", "share", "chat-ai-workbench");
		expect(
			resolveDataPaths({ env: {}, homeDir: join(tmp, "home") }).dataDir,
		).toBe(expected);
		expect(
			resolveDataPaths({
				env: { XDG_DATA_HOME: "relative/xdg" },
				homeDir: join(tmp, "home"),
			}).dataDir,
		).toBe(expected);
	});

	it("overrides config, secrets and ChatGPT auth paths by option, then env", () => {
		const env = {
			CAW_DATA_DIR: join(tmp, "data"),
			CAW_CONFIG: join(tmp, "env-config.json"),
			CAW_SECRETS: join(tmp, "env-secrets.json"),
			CAW_CHATGPT_AUTH: join(tmp, "env-chatgpt-auth.json"),
		};
		expect(resolveDataPaths({ env, homeDir: tmp })).toMatchObject({
			dataDir: join(tmp, "data"),
			configPath: join(tmp, "env-config.json"),
			secretsPath: join(tmp, "env-secrets.json"),
			chatgptAuthPath: join(tmp, "env-chatgpt-auth.json"),
			schemaPath: join(tmp, "data", "config.schema.json"),
		});
		expect(
			resolveDataPaths({
				env,
				homeDir: tmp,
				configPath: join(tmp, "arg-config.json"),
				secretsPath: join(tmp, "arg-secrets.json"),
				chatgptAuthPath: join(tmp, "arg-chatgpt-auth.json"),
			}),
		).toMatchObject({
			configPath: join(tmp, "arg-config.json"),
			secretsPath: join(tmp, "arg-secrets.json"),
			chatgptAuthPath: join(tmp, "arg-chatgpt-auth.json"),
		});
	});
});

describe("ensureDataDirs", () => {
	it("creates missing directories", () => {
		const paths = resolveDataPaths({
			dataDir: join(tmp, "a", "b"),
			configPath: join(tmp, "c", "config.json"),
			env: {},
			homeDir: tmp,
		});
		ensureDataDirs(paths);
		expect(existsSync(join(tmp, "a", "b"))).toBe(true);
		expect(existsSync(join(tmp, "c"))).toBe(true);
	});
});
