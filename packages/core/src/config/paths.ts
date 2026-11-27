import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";

export const APP_DIR_NAME = "chat-ai-workbench";

export type DataPathOptions = {
	dataDir?: string;
	configPath?: string;
	secretsPath?: string;
	chatgptAuthPath?: string;
	env?: Record<string, string | undefined>;
	homeDir?: string;
};

export type DataPaths = {
	dataDir: string;
	configPath: string;
	secretsPath: string;
	chatgptAuthPath: string;
	schemaPath: string;
};

function nonEmpty(value: string | undefined): string | undefined {
	return value === undefined || value === "" ? undefined : value;
}

export function resolveDataPaths(options: DataPathOptions = {}): DataPaths {
	const env = options.env ?? process.env;
	const xdgDataHome = nonEmpty(env.XDG_DATA_HOME);
	const dataDir = resolve(
		nonEmpty(options.dataDir) ??
			nonEmpty(env.CAW_DATA_DIR) ??
			(xdgDataHome !== undefined && isAbsolute(xdgDataHome)
				? join(xdgDataHome, APP_DIR_NAME)
				: join(options.homeDir ?? homedir(), ".local", "share", APP_DIR_NAME)),
	);
	const configPath = resolve(
		nonEmpty(options.configPath) ??
			nonEmpty(env.CAW_CONFIG) ??
			join(dataDir, "config.json"),
	);
	const secretsPath = resolve(
		nonEmpty(options.secretsPath) ??
			nonEmpty(env.CAW_SECRETS) ??
			join(dataDir, "secrets.json"),
	);
	const chatgptAuthPath = resolve(
		nonEmpty(options.chatgptAuthPath) ??
			nonEmpty(env.CAW_CHATGPT_AUTH) ??
			join(dataDir, "chatgpt-auth.json"),
	);
	return {
		dataDir,
		configPath,
		secretsPath,
		chatgptAuthPath,
		schemaPath: join(dataDir, "config.schema.json"),
	};
}

export function ensureDataDirs(paths: DataPaths): void {
	mkdirSync(paths.dataDir, { recursive: true });
	mkdirSync(dirname(paths.configPath), { recursive: true });
	mkdirSync(dirname(paths.secretsPath), { recursive: true });
	mkdirSync(dirname(paths.chatgptAuthPath), { recursive: true });
}
