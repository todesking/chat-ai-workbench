import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	type Db,
	DEFAULT_MIGRATIONS_FOLDER,
	hasPendingMigrations,
	migrateDatabase,
	openDatabase,
	openMemoryDatabase,
} from "./database.ts";
import { readJournal } from "./test-helpers.ts";

let dir: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "caw-db-"));
});

afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

function tableNames(file: string): string[] {
	const sqlite = new Database(file, { readonly: true });
	try {
		return sqlite
			.prepare(
				"SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
			)
			.pluck()
			.all()
			.map(String);
	} finally {
		sqlite.close();
	}
}

// Copies the shipped migrations and appends a synthetic one so that an
// existing database has something pending.
function migrationsWithExtra(target: string): string {
	mkdirSync(join(target, "meta"), { recursive: true });
	const journal = readJournal(DEFAULT_MIGRATIONS_FOLDER);
	for (const entry of journal.entries) {
		copyFileSync(
			join(DEFAULT_MIGRATIONS_FOLDER, `${entry.tag}.sql`),
			join(target, `${entry.tag}.sql`),
		);
	}
	const last = journal.entries.at(-1);
	if (last === undefined) throw new Error("no migrations shipped");
	const extra = {
		...last,
		idx: last.idx + 1,
		when: last.when + 1000,
		tag: "9999_extra",
	};
	writeFileSync(
		join(target, `${extra.tag}.sql`),
		"CREATE TABLE `extra` (`id` integer PRIMARY KEY);",
	);
	writeFileSync(
		join(target, "meta", "_journal.json"),
		JSON.stringify({ ...journal, entries: [...journal.entries, extra] }),
	);
	return target;
}

// Writes a migrations folder with the given SQL files, a millisecond apart.
function writeMigrations(target: string, files: string[]): string {
	mkdirSync(join(target, "meta"), { recursive: true });
	const entries = files.map((sql, idx) => {
		const tag = `000${idx}_test`;
		writeFileSync(join(target, `${tag}.sql`), sql);
		return { idx, version: "6", when: 1000 + idx, tag, breakpoints: true };
	});
	writeFileSync(
		join(target, "meta", "_journal.json"),
		JSON.stringify({ version: "7", dialect: "sqlite", entries }),
	);
	return target;
}

function statements(...sql: string[]): string {
	return sql.join("--> statement-breakpoint\n");
}

function appliedMigrations(db: Pick<Db, "$client">): unknown[] {
	return db.$client
		.prepare(
			"SELECT id, hash, created_at, typeof(created_at) AS type FROM __drizzle_migrations ORDER BY created_at",
		)
		.all();
}

describe("openDatabase", () => {
	it("creates db.sqlite in the data directory and applies migrations", () => {
		const dataDir = join(dir, "data");
		const opened = openDatabase({ dataDir });
		try {
			expect(opened.path).toBe(join(dataDir, "db.sqlite"));
			expect(opened.preMigrationBackup).toBeUndefined();
			expect(hasPendingMigrations(opened.db)).toBe(false);
			expect(opened.db.$client.pragma("journal_mode", { simple: true })).toBe(
				"wal",
			);
			expect(opened.db.$client.pragma("foreign_keys", { simple: true })).toBe(
				1,
			);
			// NORMAL: in WAL mode, a crash of the app loses nothing committed.
			expect(opened.db.$client.pragma("synchronous", { simple: true })).toBe(1);
		} finally {
			opened.close();
		}
		expect(tableNames(join(dataDir, "db.sqlite"))).toEqual(
			expect.arrayContaining([
				"blobs",
				"conversations",
				"generation_llm_calls",
				"generations",
				"messages",
			]),
		);
		expect(existsSync(join(dataDir, "backups"))).toBe(false);
	});

	it("does not back up when nothing is pending", () => {
		openDatabase({ dataDir: dir }).close();
		const reopened = openDatabase({ dataDir: dir });
		reopened.close();
		expect(reopened.preMigrationBackup).toBeUndefined();
		expect(existsSync(join(dir, "backups"))).toBe(false);
	});

	it("backs up an existing database before applying pending migrations", () => {
		const first = openDatabase({ dataDir: dir });
		first.db.$client
			.prepare(
				"INSERT INTO conversations (id, title, created_at, updated_at) VALUES ('c1', 'kept', 1, 1)",
			)
			.run();
		first.close();

		const migrationsFolder = migrationsWithExtra(join(dir, "migrations"));
		const now = Date.UTC(2026, 0, 2, 3, 4, 5, 6);
		const second = openDatabase({ dataDir: dir, migrationsFolder, now });
		second.close();

		const backup = second.preMigrationBackup;
		expect(backup).toBe(
			join(dir, "backups", "2026-01-02T03-04-05-006Z-pre-migration.sqlite"),
		);
		if (backup === undefined) throw new Error("unreachable");
		expect(tableNames(backup)).not.toContain("extra");
		const sqlite = new Database(backup, { readonly: true });
		expect(
			sqlite.prepare("SELECT title FROM conversations").pluck().get(),
		).toBe("kept");
		sqlite.close();
		expect(tableNames(join(dir, "db.sqlite"))).toContain("extra");

		const third = openDatabase({ dataDir: dir, migrationsFolder });
		third.close();
		expect(third.preMigrationBackup).toBeUndefined();
		expect(readdirSync(join(dir, "backups"))).toHaveLength(1);
	});

	it("does not back up a fresh database even when the file exists", () => {
		const sqlite = new Database(join(dir, "db.sqlite"));
		sqlite
			.prepare(
				"CREATE TABLE __drizzle_migrations (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at numeric)",
			)
			.run();
		sqlite.close();
		const opened = openDatabase({ dataDir: dir });
		opened.close();
		expect(opened.preMigrationBackup).toBeUndefined();
		expect(existsSync(join(dir, "backups"))).toBe(false);
	});
});

describe("backup", () => {
	it("writes a consistent copy into backups/ and returns its path", () => {
		const opened = openDatabase({ dataDir: dir });
		try {
			opened.db.$client
				.prepare(
					"INSERT INTO conversations (id, created_at, updated_at) VALUES ('c1', 1, 1)",
				)
				.run();
			const first = opened.backup();
			const second = opened.backup();
			expect(first).not.toBe(second);
			for (const path of [first, second]) {
				expect(path.startsWith(join(dir, "backups"))).toBe(true);
				expect(basename(path)).toMatch(/^\d{4}-\d{2}-\d{2}T[\d-]+Z.*\.sqlite$/);
				const sqlite = new Database(path, { readonly: true });
				expect(
					sqlite.prepare("SELECT count(*) FROM conversations").pluck().get(),
				).toBe(1);
				sqlite.close();
			}
		} finally {
			opened.close();
		}
	});
});

describe("openMemoryDatabase", () => {
	it("syncs less often than every commit", () => {
		const db = openMemoryDatabase();
		try {
			expect(db.$client.pragma("synchronous", { simple: true })).toBe(1);
		} finally {
			db.$client.close();
		}
	});

	it("applies migrations and enforces foreign keys", () => {
		const db = openMemoryDatabase();
		try {
			expect(hasPendingMigrations(db)).toBe(false);
			expect(() =>
				db.$client
					.prepare(
						"INSERT INTO messages (id, conversation_id, role, content, created_at) VALUES ('m', 'missing', 'user', '[]', 1)",
					)
					.run(),
			).toThrow(/FOREIGN KEY/);
		} finally {
			db.$client.close();
		}
	});
});

describe("migrateDatabase", () => {
	const PARENT_AND_CHILD = statements(
		"CREATE TABLE parent (id text PRIMARY KEY NOT NULL, old text);",
		"CREATE TABLE child (id text PRIMARY KEY NOT NULL, parent_id text NOT NULL REFERENCES parent(id) ON DELETE cascade);",
	);
	const REBUILD_PARENT = statements(
		"PRAGMA foreign_keys=OFF;",
		"CREATE TABLE __new_parent (id text PRIMARY KEY NOT NULL);",
		"INSERT INTO __new_parent (id) SELECT id FROM parent;",
		"DROP TABLE parent;",
		"ALTER TABLE __new_parent RENAME TO parent;",
		"PRAGMA foreign_keys=ON;",
	);

	let db: Db;

	beforeEach(() => {
		db = openMemoryDatabase({
			migrationsFolder: writeMigrations(join(dir, "before"), [
				PARENT_AND_CHILD,
			]),
		});
		db.$client.exec(`
			INSERT INTO parent (id, old) VALUES ('p1', 'a'), ('p2', 'b');
			INSERT INTO child (id, parent_id) VALUES ('c1', 'p1'), ('c2', 'p1'), ('c3', 'p2');
		`);
	});

	afterEach(() => {
		db.$client.close();
	});

	function migrateWith(...files: string[]): void {
		migrateDatabase(db, {
			migrationsFolder: writeMigrations(join(dir, "after"), [
				PARENT_AND_CHILD,
				...files,
			]),
		});
	}

	function snapshot() {
		return {
			schema: db.$client
				.prepare("SELECT name, sql FROM sqlite_master ORDER BY name")
				.all(),
			parents: db.$client.prepare("SELECT * FROM parent ORDER BY id").all(),
			children: db.$client.prepare("SELECT * FROM child ORDER BY id").all(),
			applied: appliedMigrations(db),
		};
	}

	function foreignKeys(): unknown {
		return db.$client.pragma("foreign_keys", { simple: true });
	}

	it("keeps the rows that reference a rebuilt table", () => {
		const before = snapshot();

		migrateWith(REBUILD_PARENT);

		const after = snapshot();
		expect(after.parents).toEqual([{ id: "p1" }, { id: "p2" }]);
		expect(after.children).toEqual(before.children);
		expect(after.applied).toHaveLength(2);
		expect(foreignKeys()).toBe(1);
		db.$client.prepare("DELETE FROM parent WHERE id = 'p1'").run();
		expect(snapshot().children).toEqual([{ id: "c3", parent_id: "p2" }]);
	});

	it("rolls back every migration when foreign key violations are left", () => {
		const before = snapshot();

		expect(() =>
			migrateWith(
				"CREATE TABLE extra (id integer PRIMARY KEY);",
				"DELETE FROM parent WHERE id = 'p1';",
			),
		).toThrow(/foreign key violations in: child \(2\)$/);

		expect(snapshot()).toEqual(before);
		expect(foreignKeys()).toBe(1);
	});

	it("rolls back every migration when a statement fails", () => {
		const before = snapshot();

		expect(() =>
			migrateWith(
				REBUILD_PARENT,
				statements(
					"CREATE TABLE extra (id integer PRIMARY KEY);",
					"INSERT INTO missing (id) VALUES (1);",
				),
			),
		).toThrow(/no such table: missing/);

		expect(snapshot()).toEqual(before);
		expect(foreignKeys()).toBe(1);
	});

	it("reclaims the space freed by the migrations", () => {
		db.$client
			.prepare("INSERT INTO parent (id, old) VALUES ('p3', ?)")
			.run("x".repeat(100_000));

		migrateWith(REBUILD_PARENT);

		expect(db.$client.pragma("freelist_count", { simple: true })).toBe(0);
	});
});

describe("databases migrated by drizzle", () => {
	it("are opened without applying their migrations again", () => {
		const sqlite = new Database(join(dir, "db.sqlite"));
		migrate(drizzle(sqlite), { migrationsFolder: DEFAULT_MIGRATIONS_FOLDER });
		const applied = appliedMigrations({ $client: sqlite });
		sqlite.close();
		expect(applied).toHaveLength(
			readJournal(DEFAULT_MIGRATIONS_FOLDER).entries.length,
		);

		const opened = openDatabase({ dataDir: dir });
		expect(opened.preMigrationBackup).toBeUndefined();
		expect(appliedMigrations(opened.db)).toEqual(applied);
		opened.close();

		const updated = openDatabase({
			dataDir: dir,
			migrationsFolder: migrationsWithExtra(join(dir, "migrations")),
		});
		const updatedApplied = appliedMigrations(updated.db);
		updated.close();
		expect(updatedApplied.slice(0, -1)).toEqual(applied);
		expect(updatedApplied).toHaveLength(applied.length + 1);
	});

	it("have the same migration records as the ones migrated here", () => {
		const sqlite = new Database(":memory:");
		migrate(drizzle(sqlite), { migrationsFolder: DEFAULT_MIGRATIONS_FOLDER });
		const db = openMemoryDatabase();
		try {
			expect(appliedMigrations(db)).toEqual(
				appliedMigrations({ $client: sqlite }),
			);
			const columns = "SELECT * FROM pragma_table_info('__drizzle_migrations')";
			expect(db.$client.prepare(columns).all()).toEqual(
				sqlite.prepare(columns).all(),
			);
		} finally {
			db.$client.close();
			sqlite.close();
		}
	});
});
