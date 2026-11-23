import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Db } from "./database.ts";

function formatTimestamp(now: number): string {
	return new Date(now).toISOString().replace(/[:.]/g, "-");
}

function uniquePath(dir: string, base: string): string {
	let candidate = join(dir, `${base}.sqlite`);
	for (let i = 1; existsSync(candidate); i++) {
		candidate = join(dir, `${base}-${i}.sqlite`);
	}
	return candidate;
}

export type BackupOptions = {
	backupsDir: string;
	suffix?: string;
	now?: number;
};

export function backupDatabase(db: Db, options: BackupOptions): string {
	mkdirSync(options.backupsDir, { recursive: true });
	const base = formatTimestamp(options.now ?? Date.now());
	const path = uniquePath(
		options.backupsDir,
		options.suffix === undefined ? base : `${base}-${options.suffix}`,
	);
	db.$client.prepare("VACUUM INTO ?").run(path);
	return path;
}
