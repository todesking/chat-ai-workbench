import * as z from "zod";
import type { Logger } from "../logger.ts";
import { PrivateFile } from "../private-file.ts";

const SecretsSchema = z.record(z.string(), z.string());

export class SecretsFileError extends Error {
	override name = "SecretsFileError";
}

export class SecretsFile {
	readonly path: string;
	readonly #file: PrivateFile;

	constructor(path: string, logger: Logger) {
		this.path = path;
		this.#file = new PrivateFile(path, logger);
	}

	ensure(): void {
		if (this.#file.read() === undefined) this.#write({});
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

	#read(): Record<string, string> {
		const raw = this.#file.read();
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
		this.#file.write(secrets);
	}
}
