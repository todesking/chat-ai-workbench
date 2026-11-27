import { type FSWatcher, readFileSync, statSync, watch } from "node:fs";
import { dirname, isAbsolute, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";
import type * as z from "zod";
import { type ChatGptAuth, ChatGptAuthError } from "../chatgpt/oauth.ts";
import { isErrnoException, writeFileAtomic } from "../fs-util.ts";
import { consoleLogger, type Logger } from "../logger.ts";
import type { PresetSettings } from "../settings.ts";
import { uuidv7 } from "../uuid.ts";
import { ApiKeyError, ApiKeyResolver } from "./api-key.ts";
import {
	type DataPathOptions,
	type DataPaths,
	ensureDataDirs,
	resolveDataPaths,
} from "./paths.ts";
import {
	type ApiKeySource,
	type Config,
	ConfigSchema,
	configJsonSchema,
	createDefaultConfig,
	type Preset,
	type ProviderConfig,
	type TitleGenerationConfig,
	type UiConfig,
} from "./schema.ts";
import { SecretsFile } from "./secrets.ts";

export type ConfigIssue = { path: (string | number)[]; message: string };

export type ConfigLoadError = {
	kind: "missing" | "read" | "parse" | "schema";
	message: string;
	issues?: ConfigIssue[];
};

export type ConfigStoreEvent =
	| { type: "change"; config: Config }
	| { type: "error"; error: ConfigLoadError };

export type ConfigStoreErrorCode =
	| "config-invalid"
	| "validation"
	| "provider-not-found"
	| "preset-not-found";

export class ConfigStoreError extends Error {
	override name = "ConfigStoreError";
	readonly code: ConfigStoreErrorCode;
	readonly issues: ConfigIssue[] | undefined;

	constructor(
		code: ConfigStoreErrorCode,
		message: string,
		issues?: ConfigIssue[],
	) {
		super(message);
		this.code = code;
		this.issues = issues;
	}
}

export type ChatGptAuthSource = Pick<
	ChatGptAuth,
	"getAccessToken" | "requestRefresh"
>;

export type ConfigStoreOptions = DataPathOptions & {
	watch?: boolean;
	watchDebounceMs?: number;
	commandTimeoutMs?: number;
	logger?: Logger;
	// Supplies the access tokens of chatgpt providers.
	chatgptAuth?: ChatGptAuthSource;
};

export type AppSettingsPatch = {
	defaultPresetId?: string | null;
	titleGeneration?: TitleGenerationConfig | null;
	ui?: UiConfig | null;
};

const DEFAULT_WATCH_DEBOUNCE_MS = 50;
const WATCH_RETRY_MS = 1000;
const WATCH_SETTLE_MS = 200;

function serialize(value: unknown): string {
	return `${JSON.stringify(value, null, 2)}\n`;
}

function toIssues(error: z.ZodError): ConfigIssue[] {
	return error.issues.map((issue) => ({
		path: issue.path.filter((p): p is string | number => typeof p !== "symbol"),
		message: issue.message,
	}));
}

function formatIssues(issues: ConfigIssue[]): string {
	return issues
		.map((issue) =>
			issue.path.length === 0
				? issue.message
				: `${issue.path.join(".")}: ${issue.message}`,
		)
		.join("; ");
}

function schemaRef(configPath: string, schemaPath: string): string {
	const rel = relative(dirname(configPath), schemaPath);
	if (isAbsolute(rel)) return pathToFileURL(schemaPath).href;
	const posix = rel.split(sep).join("/");
	return posix.startsWith("../") ? posix : `./${posix}`;
}

function readIfExists(path: string): string | undefined {
	try {
		return readFileSync(path, "utf8");
	} catch (error) {
		if (isErrnoException(error) && error.code === "ENOENT") return undefined;
		throw error;
	}
}

function providerIn(config: Config, name: string): ProviderConfig | undefined {
	return Object.hasOwn(config.providers, name)
		? config.providers[name]
		: undefined;
}

export class ConfigStore {
	readonly paths: DataPaths;
	readonly #logger: Logger;
	readonly #secrets: SecretsFile;
	readonly #apiKeys: ApiKeyResolver;
	readonly #chatgptAuth: ChatGptAuthSource | undefined;
	readonly #debounceMs: number;
	readonly #listeners = new Set<(event: ConfigStoreEvent) => void>();
	#config: Config;
	#error: ConfigLoadError | null = null;
	#lastRaw: string | undefined;
	#watcher: FSWatcher | undefined;
	#watchedIno: number | undefined;
	#rearm = false;
	#reloadTimer: ReturnType<typeof setTimeout> | undefined;
	#closed = false;

	static open(options: ConfigStoreOptions = {}): ConfigStore {
		const store = new ConfigStore(options);
		if (options.watch ?? true) store.#startWatching();
		return store;
	}

	private constructor(options: ConfigStoreOptions) {
		this.paths = resolveDataPaths(options);
		this.#logger = options.logger ?? consoleLogger;
		this.#debounceMs = options.watchDebounceMs ?? DEFAULT_WATCH_DEBOUNCE_MS;
		this.#secrets = new SecretsFile(this.paths.secretsPath, this.#logger);
		this.#apiKeys = new ApiKeyResolver({
			readSecret: (name) => this.#secrets.get(name),
			env: options.env,
			commandTimeoutMs: options.commandTimeoutMs,
		});
		this.#chatgptAuth = options.chatgptAuth;
		ensureDataDirs(this.paths);
		this.#writeSchema();
		const defaults = createDefaultConfig(
			schemaRef(this.paths.configPath, this.paths.schemaPath),
		);
		if (readIfExists(this.paths.configPath) === undefined) {
			writeFileAtomic(this.paths.configPath, serialize(defaults));
		}
		this.#secrets.ensure();
		this.#config = defaults;
		this.reload();
	}

	getConfig(): Config {
		return structuredClone(this.#config);
	}

	getLoadError(): ConfigLoadError | null {
		return this.#error === null ? null : structuredClone(this.#error);
	}

	subscribe(listener: (event: ConfigStoreEvent) => void): () => void {
		this.#listeners.add(listener);
		return () => {
			this.#listeners.delete(listener);
		};
	}

	// Re-reads config.json. On invalid content the last valid config is kept
	// and the error is exposed through getLoadError().
	reload(): void {
		let raw: string | undefined;
		try {
			raw = readIfExists(this.paths.configPath);
		} catch (error) {
			this.#lastRaw = undefined;
			this.#setError({
				kind: "read",
				message: `Failed to read ${this.paths.configPath}: ${error instanceof Error ? error.message : String(error)}`,
			});
			return;
		}
		if (raw === undefined) {
			this.#lastRaw = undefined;
			this.#setError({
				kind: "missing",
				message: `${this.paths.configPath} does not exist`,
			});
			return;
		}
		if (raw === this.#lastRaw) return;
		this.#lastRaw = raw;
		let json: unknown;
		try {
			json = JSON.parse(raw);
		} catch (error) {
			this.#setError({
				kind: "parse",
				message: `Failed to parse ${this.paths.configPath}: ${error instanceof Error ? error.message : String(error)}`,
			});
			return;
		}
		const result = ConfigSchema.safeParse(json);
		if (!result.success) {
			const issues = toIssues(result.error);
			this.#setError({
				kind: "schema",
				message: `Invalid ${this.paths.configPath}: ${formatIssues(issues)}`,
				issues,
			});
			return;
		}
		this.#config = result.data;
		this.#error = null;
		this.#emit({ type: "change", config: this.getConfig() });
	}

	putProvider(name: string, provider: ProviderConfig): void {
		if (name === "__proto__") {
			throw new ConfigStoreError("validation", "Invalid provider name");
		}
		const out: { previous?: ApiKeySource } = {};
		this.#mutate((config) => {
			out.previous = providerIn(config, name)?.apiKey;
			config.providers[name] = provider;
		});
		this.#clearCommandCache(out.previous);
		this.#clearCommandCache(provider.apiKey);
	}

	deleteProvider(name: string): boolean {
		const out: { previous?: ApiKeySource } = {};
		const deleted = this.#mutate((config) => {
			if (!Object.hasOwn(config.providers, name)) return false;
			out.previous = config.providers[name]?.apiKey;
			delete config.providers[name];
		});
		this.#clearCommandCache(out.previous);
		return deleted;
	}

	addPreset(input: { name: string; settings: PresetSettings }): Preset {
		const preset: Preset = { id: uuidv7(), ...input };
		this.#mutate((config) => {
			config.presets.push(preset);
		});
		return structuredClone(preset);
	}

	updatePreset(
		id: string,
		patch: { name?: string; settings?: PresetSettings },
	): Preset {
		const out: { preset?: Preset } = {};
		this.#mutate((config) => {
			const index = config.presets.findIndex((p) => p.id === id);
			const current = config.presets[index];
			if (current === undefined) return false;
			out.preset = {
				id,
				name: patch.name ?? current.name,
				settings: patch.settings ?? current.settings,
			};
			config.presets[index] = out.preset;
		});
		if (out.preset === undefined) {
			throw new ConfigStoreError("preset-not-found", `Preset ${id} not found`);
		}
		return structuredClone(out.preset);
	}

	deletePreset(id: string): boolean {
		return this.#mutate((config) => {
			const presets = config.presets.filter((p) => p.id !== id);
			if (presets.length === config.presets.length) return false;
			config.presets = presets;
		});
	}

	// null removes the setting; undefined leaves it unchanged.
	updateAppSettings(patch: AppSettingsPatch): void {
		this.#mutate((config) => {
			for (const key of ["defaultPresetId", "titleGeneration", "ui"] as const) {
				const value = patch[key];
				if (value === undefined) continue;
				if (value === null) delete config[key];
				else Object.assign(config, { [key]: value });
			}
		});
	}

	hasSecret(name: string): boolean {
		return this.#secrets.has(name);
	}

	listSecretNames(): string[] {
		return this.#secrets.names();
	}

	setSecret(name: string, value: string): void {
		this.#secrets.set(name, value);
	}

	deleteSecret(name: string): boolean {
		return this.#secrets.delete(name);
	}

	async resolveApiKey(providerName: string): Promise<string | undefined> {
		const provider = this.#config.providers[providerName];
		if (provider === undefined) {
			throw new ConfigStoreError(
				"provider-not-found",
				`Provider ${providerName} not found`,
			);
		}
		if (provider.type === "chatgpt") {
			return this.#chatgptAccessToken(providerName);
		}
		return this.#apiKeys.resolve(provider.apiKey);
	}

	// Called after a key was rejected. Drops the cached key of a provider
	// whose key comes from a command, so that the command runs again on the
	// next request (other key sources are not cached), and makes a chatgpt
	// provider refresh its access token before the next use.
	invalidateApiKey(providerName: string): void {
		const provider = providerIn(this.#config, providerName);
		if (provider?.type === "chatgpt") {
			this.#chatgptAuth?.requestRefresh(providerName);
			return;
		}
		this.#clearCommandCache(provider?.apiKey);
	}

	close(): void {
		this.#closed = true;
		clearTimeout(this.#reloadTimer);
		this.#watcher?.close();
		this.#watcher = undefined;
		this.#listeners.clear();
	}

	// The callback returns false to skip writing. Returns whether it wrote.
	#mutate(fn: (draft: Config) => boolean | undefined): boolean {
		this.reload();
		if (this.#error !== null && this.#error.kind !== "missing") {
			throw new ConfigStoreError(
				"config-invalid",
				`Refusing to overwrite invalid config: ${this.#error.message}`,
				this.#error.issues,
			);
		}
		const draft = structuredClone(this.#config);
		if (fn(draft) === false) return false;
		const result = ConfigSchema.safeParse(draft);
		if (!result.success) {
			const issues = toIssues(result.error);
			throw new ConfigStoreError(
				"validation",
				`Invalid config: ${formatIssues(issues)}`,
				issues,
			);
		}
		const raw = serialize(draft);
		writeFileAtomic(this.paths.configPath, raw);
		this.#lastRaw = raw;
		if (this.#watcher !== undefined) {
			// The rename replaced the watched inode.
			this.#rearm = true;
			this.#scheduleReload();
		}
		this.#config = ConfigSchema.parse(JSON.parse(raw));
		this.#error = null;
		this.#emit({ type: "change", config: this.getConfig() });
		return true;
	}

	async #chatgptAccessToken(providerName: string): Promise<string> {
		if (this.#chatgptAuth === undefined) {
			throw new ApiKeyError(
				"chatgpt-unavailable",
				"Sign in with ChatGPT is not available in this server",
			);
		}
		try {
			return await this.#chatgptAuth.getAccessToken(providerName);
		} catch (error) {
			if (!(error instanceof ChatGptAuthError)) throw error;
			switch (error.code) {
				case "signed-out":
					throw new ApiKeyError(
						"chatgpt-signed-out",
						`Provider "${providerName}" is not signed in to ChatGPT. Sign in with ChatGPT in Settings → Providers.`,
					);
				case "needs-sign-in":
					throw new ApiKeyError(
						"chatgpt-needs-sign-in",
						`The ChatGPT sign-in of provider "${providerName}" is no longer valid. Sign in with ChatGPT again in Settings → Providers.`,
					);
				case "refresh-failed":
					throw new ApiKeyError("chatgpt-refresh-failed", error.message);
			}
		}
	}

	#clearCommandCache(source: ApiKeySource | undefined): void {
		if (source !== undefined && "command" in source) {
			this.#apiKeys.clearCommandCache(source.command);
		}
	}

	#writeSchema(): void {
		const raw = serialize(configJsonSchema());
		if (readIfExists(this.paths.schemaPath) !== raw) {
			writeFileAtomic(this.paths.schemaPath, raw);
		}
	}

	#setError(error: ConfigLoadError): void {
		if (
			this.#error?.kind === error.kind &&
			this.#error.message === error.message
		) {
			return;
		}
		this.#error = error;
		this.#emit({ type: "error", error: structuredClone(error) });
	}

	#emit(event: ConfigStoreEvent): void {
		for (const listener of this.#listeners) {
			try {
				listener(event);
			} catch (error) {
				this.#logger.warn(
					`Config listener failed: ${error instanceof Error ? error.message : String(error)}`,
				);
			}
		}
	}

	// Watches the file itself (following symlinks). Atomic replacements and
	// deletions end the watch on the old inode, so it is re-armed afterwards;
	// while the file is missing, re-arming is retried periodically.
	#startWatching(): void {
		if (this.#closed) return;
		this.#watcher?.close();
		this.#watcher = undefined;
		this.#rearm = false;
		try {
			this.#watchedIno = statSync(this.paths.configPath).ino;
			const watcher = watch(
				this.paths.configPath,
				{ persistent: false },
				(event) => {
					if (event === "rename") this.#rearm = true;
					this.#scheduleReload();
				},
			);
			watcher.on("error", (error) => {
				this.#logger.warn(
					`Config watcher failed for ${this.paths.configPath}: ${error.message}`,
				);
				this.#rearm = true;
				this.#scheduleReload(WATCH_RETRY_MS);
			});
			this.#watcher = watcher;
			// Changes made while the watch is being registered may not be
			// reported, so check once more after it has settled.
			this.#scheduleReload(WATCH_SETTLE_MS);
		} catch {
			this.#rearm = true;
			this.#scheduleReload(WATCH_RETRY_MS);
		}
	}

	#watchedFileReplaced(): boolean {
		if (this.#watcher === undefined) return false;
		try {
			return statSync(this.paths.configPath).ino !== this.#watchedIno;
		} catch {
			return true;
		}
	}

	#scheduleReload(delayMs: number = this.#debounceMs): void {
		if (this.#closed) return;
		clearTimeout(this.#reloadTimer);
		this.#reloadTimer = setTimeout(() => {
			this.#reloadTimer = undefined;
			if (this.#closed) return;
			if (this.#rearm || this.#watchedFileReplaced()) this.#startWatching();
			this.reload();
		}, delayMs);
		this.#reloadTimer.unref();
	}
}
