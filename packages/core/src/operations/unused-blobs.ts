import { deleteUnreferencedBlobs } from "../db/blobs.ts";
import type { Db } from "../db/database.ts";
import { errorMessage } from "../error-message.ts";
import type { GenerationRunner } from "../generation/runner.ts";
import { consoleLogger, type Logger } from "../logger.ts";

export type UnusedBlobsOptions = {
	db: Db;
	runner: Pick<GenerationRunner, "whenIdle">;
	now?: () => number;
	logger?: Logger;
};

export class UnusedBlobs {
	readonly #db: Db;
	readonly #runner: UnusedBlobsOptions["runner"];
	readonly #now: () => number;
	readonly #logger: Logger;
	#waiting: Promise<void> | undefined;

	constructor(options: UnusedBlobsOptions) {
		this.#db = options.db;
		this.#runner = options.runner;
		this.#now = options.now ?? Date.now;
		this.#logger = options.logger ?? consoleLogger;
	}

	// Deletes the blobs that no message, document or generation output refers
	// to. Blobs saved by a running tool are not referenced yet, so this waits
	// until no generation runs; calls while it waits share one deletion.
	// Failures are logged, never thrown.
	delete(): Promise<void> {
		if (this.#waiting !== undefined) return this.#waiting;
		// whenIdle may call back before it returns.
		let started = false;
		const deletion = this.#runner.whenIdle(() => {
			started = true;
			this.#waiting = undefined;
			this.#deleteNow();
		});
		if (!started) this.#waiting = deletion;
		return deletion;
	}

	#deleteNow(): void {
		try {
			deleteUnreferencedBlobs(this.#db, { now: this.#now() });
		} catch (error) {
			this.#logger.warn(
				`Failed to delete unused blobs: ${errorMessage(error)}`,
			);
		}
	}
}
