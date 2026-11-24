import { readFileSync, statSync } from "node:fs";
import * as z from "zod";
import { isErrnoException, writeFileAtomic } from "../fs-util.ts";
import type { Logger } from "../logger.ts";

export const SECRETS_FILE_MODE = 0o600;

const SecretsSchema = z.record(z.string(), z.string());

export class SecretsFileError extends Error {
	override name = "SecretsFileError";
}

export class SecretsFile {
	readonly path: string;
	readonly #logger: Logger;
	#warnedMode: number | undefined;

	constructor(path: string, logger: Logger) {
		this.path = path;
		this.#logger = logger;
	}

	ensure(): void {
		if (this.#readRaw() === undefined) this.#write({});
	}

	has(name: string): boolean {
		return Object.hasOwn(this.#read(), name);
	}

	names(): string[] {
		return Object.keys(this.#read());
	}

	get(name: string): string | undefined {
		const secrets = this.#read();
		return Object.hasOwn(secrets, name) ? secrets[name] : undefined;
	}

	set(name: string, value: string): void {
		if (name === "" || name === "__proto__") {
			throw new SecretsFileError(
				`Invalid secret name: ${JSON.stringify(name)}`,
			);
		}
		this.#write({ ...this.#read(), [name]: value });
	}

	delete(name: string): boolean {
		const secrets = this.#read();
		if (!Object.hasOwn(secrets, name)) return false;
		delete secrets[name];
		this.#write(secrets);
		return true;
	}

	#readRaw(): string | undefined {
		let raw: string;
		try {
			raw = readFileSync(this.path, "utf8");
		} catch (error) {
			if (isErrnoException(error) && error.code === "ENOENT") return undefined;
			throw error;
		}
		this.#checkMode();
		return raw;
	}

	#read(): Record<string, string> {
		const raw = this.#readRaw();
		if (raw === undefined) return {};
		let json: unknown;
		try {
			json = JSON.parse(raw);
		} catch {
			// The parser's message quotes the input, which would leak secrets.
			throw new SecretsFileError(
				`Failed to parse ${this.path}: not valid JSON`,
			);
		}
		const result = SecretsSchema.safeParse(json);
		if (!result.success) {
			throw new SecretsFileError(
				`Invalid ${this.path}: expected an object of string values`,
			);
		}
		return result.data;
	}

	#write(secrets: Record<string, string>): void {
		writeFileAtomic(this.path, `${JSON.stringify(secrets, null, 2)}\n`, {
			mode: SECRETS_FILE_MODE,
		});
	}

	#checkMode(): void {
		const mode = statSync(this.path).mode & 0o777;
		if ((mode & ~SECRETS_FILE_MODE) === 0) {
			this.#warnedMode = undefined;
			return;
		}
		if (this.#warnedMode === mode) return;
		this.#warnedMode = mode;
		this.#logger.warn(
			`${this.path} has permissions ${mode.toString(8).padStart(3, "0")}; expected 600 or stricter`,
		);
	}
}
