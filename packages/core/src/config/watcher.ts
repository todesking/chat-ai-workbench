import { type FSWatcher, statSync, watch } from "node:fs";
import type { Logger } from "../logger.ts";

const DEFAULT_DEBOUNCE_MS = 50;
const RETRY_MS = 1000;
const SETTLE_MS = 200;

export type ConfigWatcherOptions = {
	path: string;
	// Called after the file may have changed; the content can be the same.
	onChange: () => void;
	logger: Logger;
	debounceMs?: number | undefined;
};

// Watches the file itself (following symlinks). Atomic replacements and
// deletions end the watch on the old inode, so it is re-armed afterwards;
// while the file is missing, re-arming is retried periodically.
export class ConfigWatcher {
	readonly #path: string;
	readonly #onChange: () => void;
	readonly #logger: Logger;
	readonly #debounceMs: number;
	#watcher: FSWatcher | undefined;
	#watchedIno: number | undefined;
	#rearm = false;
	#timer: ReturnType<typeof setTimeout> | undefined;
	#closed = false;

	constructor(options: ConfigWatcherOptions) {
		this.#path = options.path;
		this.#onChange = options.onChange;
		this.#logger = options.logger;
		this.#debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
	}

	start(): void {
		if (this.#closed) return;
		this.#watcher?.close();
		this.#watcher = undefined;
		this.#rearm = false;
		try {
			this.#watchedIno = statSync(this.#path).ino;
			const watcher = watch(this.#path, { persistent: false }, (event) => {
				if (event === "rename") this.#rearm = true;
				this.#schedule();
			});
			watcher.on("error", (error) => {
				this.#logger.warn(
					`Config watcher failed for ${this.#path}: ${error.message}`,
				);
				this.#rearm = true;
				this.#schedule(RETRY_MS);
			});
			this.#watcher = watcher;
			// Changes made while the watch is being registered may not be
			// reported, so check once more after it has settled.
			this.#schedule(SETTLE_MS);
		} catch {
			this.#rearm = true;
			this.#schedule(RETRY_MS);
		}
	}

	// To be called after replacing the file, which also replaced the watched
	// inode.
	notifyReplaced(): void {
		if (this.#watcher === undefined) return;
		this.#rearm = true;
		this.#schedule();
	}

	close(): void {
		this.#closed = true;
		clearTimeout(this.#timer);
		this.#watcher?.close();
		this.#watcher = undefined;
	}

	#fileReplaced(): boolean {
		if (this.#watcher === undefined) return false;
		try {
			return statSync(this.#path).ino !== this.#watchedIno;
		} catch {
			return true;
		}
	}

	#schedule(delayMs: number = this.#debounceMs): void {
		if (this.#closed) return;
		clearTimeout(this.#timer);
		this.#timer = setTimeout(() => {
			this.#timer = undefined;
			if (this.#closed) return;
			if (this.#rearm || this.#fileReplaced()) this.start();
			this.#onChange();
		}, delayMs);
		this.#timer.unref();
	}
}
