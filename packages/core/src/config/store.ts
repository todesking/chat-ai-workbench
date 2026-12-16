import { type FSWatcher, readFileSync, statSync, watch } from "node:fs";
import { dirname, isAbsolute, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { errorMessage } from "../error-message.ts";
import { isErrnoException, writeFileAtomic } from "../fs-util.ts";
import { consoleLogger, type Logger } from "../logger.ts";
import {
	type Config,
	ConfigSchema,
	configJsonSchema,
	createDefaultConfig,
	type Preset,
	type TitleGenerationConfig,
	type UiConfig,
} from "../shared/config.ts";
import type { JsonObject } from "../shared/json-value.ts";
import type { ProviderConfig } from "../shared/providers.ts";
import {
	formatIssues,
	type PresetSettings,
	type SettingsIssue,
	zodIssues,
} from "../shared/settings.ts";
import { uuidv7 } from "../uuid.ts";
import {
	type DataPathOptions,
	type DataPaths,
	ensureDataDirs,
	resolveDataPaths,
} from "./paths.ts";

export type ConfigIssue = SettingsIssue;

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

export type ConfigStoreOptions = DataPathOptions & {
	watch?: boolean;
	watchDebounceMs?: number;
	logger?: Logger;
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
		ensureDataDirs(this.paths);
		this.#writeSchema();
		const defaults = createDefaultConfig(
			schemaRef(this.paths.configPath, this.paths.schemaPath),
		);
		if (readIfExists(this.paths.configPath) === undefined) {
			writeFileAtomic(this.paths.configPath, serialize(defaults));
		}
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
				message: `Failed to read ${this.paths.configPath}: ${errorMessage(error)}`,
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
				message: `Failed to parse ${this.paths.configPath}: ${errorMessage(error)}`,
			});
			return;
		}
		const result = ConfigSchema.safeParse(json);
		if (!result.success) {
			const issues = zodIssues(result.error);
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

	// Returns the provider it replaced. Use Providers.put, which also cleans
	// up the credentials of the replaced provider.
	putProvider(
		name: string,
		provider: ProviderConfig,
	): ProviderConfig | undefined {
		if (name === "__proto__") {
			throw new ConfigStoreError("validation", "Invalid provider name");
		}
		const out: { previous?: ProviderConfig } = {};
		this.#mutate((config) => {
			out.previous = providerIn(config, name);
			config.providers[name] = provider;
		});
		return out.previous;
	}

	// Returns the deleted provider (undefined if there was none). Use
	// Providers.delete, which also cleans up its credentials.
	deleteProvider(name: string): ProviderConfig | undefined {
		const out: { previous?: ProviderConfig } = {};
		this.#mutate((config) => {
			out.previous = providerIn(config, name);
			if (out.previous === undefined) return false;
			delete config.providers[name];
		});
		return out.previous;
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

	// Replaces the default options of a tool (null removes them), keeping its
	// other settings; a tool left with no settings loses its entry. Returns
	// whether the file changed.
	setToolOptions(name: string, options: JsonObject | null): boolean {
		if (name === "__proto__") {
			throw new ConfigStoreError("validation", "Invalid tool name");
		}
		return this.#mutate((config) => {
			const tools = config.tools ?? {};
			const { options: previous, ...rest } = Object.hasOwn(tools, name)
				? (tools[name] ?? {})
				: {};
			if (options === null && previous === undefined) return false;
			const next = options === null ? rest : { ...rest, options };
			if (Object.keys(next).length === 0) delete tools[name];
			else tools[name] = next;
			if (Object.keys(tools).length === 0) delete config.tools;
			else config.tools = tools;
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
			const issues = zodIssues(result.error);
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
				this.#logger.warn(`Config listener failed: ${errorMessage(error)}`);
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
