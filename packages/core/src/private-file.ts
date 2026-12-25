import { readFileSync, statSync } from "node:fs";
import { isErrnoException, writeFileAtomic } from "./fs-util.ts";
import type { Logger } from "./logger.ts";

const PRIVATE_FILE_MODE = 0o600;

// A JSON file that only its owner may read. Callers parse what `read` returns,
// and must keep the parser's message out of errors and logs: it quotes the
// input.
export class PrivateFile {
	readonly path: string;
	readonly #logger: Logger;
	#warnedMode: number | undefined;

	constructor(path: string, logger: Logger) {
		this.path = path;
		this.#logger = logger;
	}

	// Returns undefined if the file does not exist.
	read(): string | undefined {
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

	write(value: unknown): void {
		writeFileAtomic(this.path, `${JSON.stringify(value, null, 2)}\n`, {
			mode: PRIVATE_FILE_MODE,
		});
	}

	#checkMode(): void {
		const mode = statSync(this.path).mode & 0o777;
		if ((mode & ~PRIVATE_FILE_MODE) === 0) {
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
