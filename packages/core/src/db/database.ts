import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import {
	type BetterSQLite3Database,
	drizzle,
} from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { backupDatabase } from "./backup.ts";
import * as schema from "./schema.ts";

export type Db = BetterSQLite3Database<typeof schema> & {
	$client: Database.Database;
};

export const DEFAULT_MIGRATIONS_FOLDER = fileURLToPath(
	new URL("../../migrations", import.meta.url),
);

const MIGRATIONS_TABLE = "__drizzle_migrations";

export function dbPathFor(dataDir: string): string {
	return join(dataDir, "db.sqlite");
}

export function backupsDirFor(dataDir: string): string {
	return join(dataDir, "backups");
}

function createDb(filename: string): Db {
	const sqlite = new Database(filename);
	sqlite.pragma("journal_mode = WAL");
	sqlite.pragma("foreign_keys = ON");
	sqlite.pragma("busy_timeout = 5000");
	return drizzle(sqlite, { schema });
}

function hasUserTables(db: Db): boolean {
	const row = db.$client
		.prepare(
			"SELECT 1 FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> ? LIMIT 1",
		)
		.get(MIGRATIONS_TABLE);
	return row !== undefined;
}

function lastAppliedMigration(db: Db): number | undefined {
	const table = db.$client
		.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
		.get(MIGRATIONS_TABLE);
	if (table === undefined) return undefined;
	const value: unknown = db.$client
		.prepare(
			`SELECT created_at FROM "${MIGRATIONS_TABLE}" ORDER BY created_at DESC LIMIT 1`,
		)
		.pluck()
		.get();
	return typeof value === "number" || typeof value === "string"
		? Number(value)
		: undefined;
}

export function hasPendingMigrations(
	db: Db,
	migrationsFolder: string = DEFAULT_MIGRATIONS_FOLDER,
): boolean {
	const last = lastAppliedMigration(db);
	return readMigrationFiles({ migrationsFolder }).some(
		(m) => last === undefined || last < m.folderMillis,
	);
}

export type MigrateOptions = {
	migrationsFolder?: string;
	backupsDir?: string;
	now?: number;
};

// Returns the path of the pre-migration backup, if one was taken.
export function migrateDatabase(
	db: Db,
	options: MigrateOptions = {},
): string | undefined {
	const migrationsFolder =
		options.migrationsFolder ?? DEFAULT_MIGRATIONS_FOLDER;
	if (!hasPendingMigrations(db, migrationsFolder)) return undefined;
	let backupPath: string | undefined;
	if (options.backupsDir !== undefined && hasUserTables(db)) {
		backupPath = backupDatabase(db, {
			backupsDir: options.backupsDir,
			suffix: "pre-migration",
			now: options.now,
		});
	}
	migrate(db, { migrationsFolder, migrationsTable: MIGRATIONS_TABLE });
	return backupPath;
}

export type OpenDatabaseOptions = {
	dataDir: string;
	migrationsFolder?: string;
	now?: number;
};

export type OpenedDatabase = {
	db: Db;
	path: string;
	backupsDir: string;
	preMigrationBackup: string | undefined;
	backup(): string;
	close(): void;
};

export function openDatabase(options: OpenDatabaseOptions): OpenedDatabase {
	mkdirSync(options.dataDir, { recursive: true });
	const path = dbPathFor(options.dataDir);
	const backupsDir = backupsDirFor(options.dataDir);
	const db = createDb(path);
	try {
		const preMigrationBackup = migrateDatabase(db, {
			migrationsFolder: options.migrationsFolder,
			backupsDir,
			now: options.now,
		});
		return {
			db,
			path,
			backupsDir,
			preMigrationBackup,
			backup: () => backupDatabase(db, { backupsDir }),
			close: () => db.$client.close(),
		};
	} catch (error) {
		db.$client.close();
		throw error;
	}
}

export function openMemoryDatabase(
	options: { migrationsFolder?: string } = {},
): Db {
	const db = createDb(":memory:");
	migrateDatabase(db, { migrationsFolder: options.migrationsFolder });
	return db;
}
