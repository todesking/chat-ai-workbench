import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import {
	type BetterSQLite3Database,
	drizzle,
} from "drizzle-orm/better-sqlite3";
import { type MigrationMeta, readMigrationFiles } from "drizzle-orm/migrator";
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
	// With WAL, a crash of the app cannot corrupt the database or lose a
	// commit; only a power loss may lose the last commits.
	sqlite.pragma("synchronous = NORMAL");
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

function pendingMigrations(db: Db, migrationsFolder: string): MigrationMeta[] {
	const last = lastAppliedMigration(db);
	return readMigrationFiles({ migrationsFolder }).filter(
		(m) => last === undefined || last < m.folderMillis,
	);
}

export function hasPendingMigrations(
	db: Db,
	migrationsFolder: string = DEFAULT_MIGRATIONS_FOLDER,
): boolean {
	return pendingMigrations(db, migrationsFolder).length > 0;
}

function assertNoForeignKeyViolations(db: Db): void {
	const violations = db.$client
		.prepare<[], { table: string; count: number }>(
			`SELECT "table", count(*) AS count FROM pragma_foreign_key_check GROUP BY "table" ORDER BY "table"`,
		)
		.all();
	if (violations.length === 0) return;
	const summary = violations.map((v) => `${v.table} (${v.count})`).join(", ");
	throw new Error(`Migrations left foreign key violations in: ${summary}`);
}

// Same bookkeeping as drizzle's migrate(), which cannot be used because it runs
// with foreign keys enabled: dropping a table to rebuild it would cascade to
// the rows that reference it. The pragma has no effect inside a transaction.
function applyMigrations(db: Db, migrationsFolder: string): void {
	const sqlite = db.$client;
	sqlite.pragma("foreign_keys = OFF");
	try {
		sqlite
			.transaction(() => {
				sqlite
					.prepare(
						`CREATE TABLE IF NOT EXISTS "${MIGRATIONS_TABLE}" (
				id SERIAL PRIMARY KEY,
				hash text NOT NULL,
				created_at numeric
			)`,
					)
					.run();
				const record = sqlite.prepare(
					`INSERT INTO "${MIGRATIONS_TABLE}" ("hash", "created_at") VALUES (?, ?)`,
				);
				for (const migration of pendingMigrations(db, migrationsFolder)) {
					for (const statement of migration.sql) {
						sqlite.prepare(statement).run();
					}
					record.run(migration.hash, migration.folderMillis);
				}
				assertNoForeignKeyViolations(db);
			})
			.immediate();
	} finally {
		sqlite.pragma("foreign_keys = ON");
	}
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
	const hadTables = hasUserTables(db);
	let backupPath: string | undefined;
	if (options.backupsDir !== undefined && hadTables) {
		backupPath = backupDatabase(db, {
			backupsDir: options.backupsDir,
			suffix: "pre-migration",
			now: options.now,
		});
	}
	applyMigrations(db, migrationsFolder);
	if (hadTables) db.$client.exec("VACUUM");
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
