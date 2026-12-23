import { join } from "node:path";
import Database from "better-sqlite3";

// Long enough for a server that is just shutting down to finish.
const LOCK_TIMEOUT_MS = 1000;

export class DataDirInUseError extends Error {
	override name = "DataDirInUseError";
	readonly dataDir: string;

	constructor(dataDir: string) {
		super(`Another server is already using the data directory ${dataDir}`);
		this.dataDir = dataDir;
	}
}

export type DataDirLock = { release(): void };

// Held as an open exclusive transaction on `server.lock`, which the OS lets go
// of when the process dies, so a crash leaves no stale lock.
export function lockDataDir(dataDir: string): DataDirLock {
	const sqlite = new Database(join(dataDir, "server.lock"), {
		timeout: LOCK_TIMEOUT_MS,
	});
	try {
		sqlite.exec("BEGIN EXCLUSIVE");
	} catch (error) {
		sqlite.close();
		if (
			error instanceof Database.SqliteError &&
			error.code.startsWith("SQLITE_BUSY")
		) {
			throw new DataDirInUseError(dataDir);
		}
		throw error;
	}
	return { release: () => sqlite.close() };
}
