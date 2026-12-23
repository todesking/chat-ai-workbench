import { execFile } from "node:child_process";
import type { ApiKeySource } from "../shared/providers.ts";

export const DEFAULT_COMMAND_TIMEOUT_MS = 10_000;

export type ApiKeyErrorCode =
	| "secret-not-found"
	| "env-not-set"
	| "command-failed"
	| "command-timeout"
	| "command-empty-output"
	| "invalid-key"
	| "chatgpt-unavailable"
	| "chatgpt-signed-out"
	| "chatgpt-needs-sign-in"
	| "chatgpt-refresh-failed";

// Key errors that mean the provider's credentials are missing or rejected
// (rather than misconfigured); a generation fails with authentication_failed.
export function isAuthenticationKeyError(error: unknown): boolean {
	return (
		error instanceof ApiKeyError &&
		(error.code === "chatgpt-signed-out" ||
			error.code === "chatgpt-needs-sign-in" ||
			error.code === "chatgpt-refresh-failed")
	);
}

export class ApiKeyError extends Error {
	override name = "ApiKeyError";
	readonly code: ApiKeyErrorCode;

	constructor(code: ApiKeyErrorCode, message: string) {
		super(message);
		this.code = code;
	}
}

// fetch quotes a header value it refuses in its error message, which ends up in
// tool results and generation errors. So refuse such keys here, without quoting
// them.
function checkedKey(key: string, origin: string): string {
	if (/[^\x20-\x7e]/.test(key)) {
		throw new ApiKeyError(
			"invalid-key",
			`The API key from ${origin} contains characters that are not printable ASCII, such as a line break`,
		);
	}
	return key;
}

export type ApiKeyResolverOptions = {
	readSecret: (name: string) => string | undefined;
	env?: Record<string, string | undefined>;
	commandTimeoutMs?: number;
};

export class ApiKeyResolver {
	readonly #readSecret: (name: string) => string | undefined;
	readonly #env: Record<string, string | undefined>;
	readonly #timeoutMs: number;
	readonly #commandCache = new Map<string, Promise<string>>();

	constructor(options: ApiKeyResolverOptions) {
		this.#readSecret = options.readSecret;
		this.#env = options.env ?? process.env;
		this.#timeoutMs = options.commandTimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS;
	}

	// Resolves to undefined when no key is configured (e.g. local LLMs).
	async resolve(source: ApiKeySource | undefined): Promise<string | undefined> {
		if (source === undefined) return undefined;
		if ("secret" in source) {
			const value = this.#readSecret(source.secret)?.trim();
			if (value === undefined || value === "") {
				throw new ApiKeyError(
					"secret-not-found",
					`Secret "${source.secret}" is not set`,
				);
			}
			return checkedKey(value, `secret "${source.secret}"`);
		}
		if ("env" in source) {
			const value = this.#env[source.env]?.trim();
			if (value === undefined || value === "") {
				throw new ApiKeyError(
					"env-not-set",
					`Environment variable ${source.env} is not set`,
				);
			}
			return checkedKey(value, `environment variable ${source.env}`);
		}
		return this.#resolveCommand(source.command);
	}

	clearCommandCache(command?: string[]): void {
		if (command === undefined) this.#commandCache.clear();
		else this.#commandCache.delete(JSON.stringify(command));
	}

	#resolveCommand(command: string[]): Promise<string> {
		const key = JSON.stringify(command);
		const cached = this.#commandCache.get(key);
		if (cached !== undefined) return cached;
		const promise = this.#runCommand(command);
		this.#commandCache.set(key, promise);
		promise.catch(() => {
			if (this.#commandCache.get(key) === promise) {
				this.#commandCache.delete(key);
			}
		});
		return promise;
	}

	#runCommand(command: string[]): Promise<string> {
		const [file, ...args] = command;
		const display = command.join(" ");
		return new Promise((resolve, reject) => {
			if (file === undefined || file === "") {
				reject(new ApiKeyError("command-failed", "Command is empty"));
				return;
			}
			execFile(
				file,
				args,
				{
					shell: false,
					timeout: this.#timeoutMs,
					env: { ...process.env, ...this.#env },
					windowsHide: true,
				},
				(error, stdout, stderr) => {
					if (error !== null) {
						if (error.killed && error.signal !== null) {
							reject(
								new ApiKeyError(
									"command-timeout",
									`Command timed out after ${this.#timeoutMs}ms: ${display}`,
								),
							);
							return;
						}
						const detail = String(stderr).trim();
						reject(
							new ApiKeyError(
								"command-failed",
								`Command failed (${error.code ?? error.signal ?? error.message}): ${display}${detail === "" ? "" : `\n${detail}`}`,
							),
						);
						return;
					}
					const key = String(stdout).trim();
					if (key === "") {
						reject(
							new ApiKeyError(
								"command-empty-output",
								`Command produced no output: ${display}`,
							),
						);
						return;
					}
					try {
						resolve(checkedKey(key, `command: ${display}`));
					} catch (invalid) {
						reject(invalid);
					}
				},
			);
		});
	}
}
