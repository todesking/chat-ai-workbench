import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_MIGRATIONS_FOLDER } from "./database.ts";

type JournalEntry = { idx: number; when: number; tag: string };

export function readJournal(folder: string): {
	version: string;
	dialect: string;
	entries: JournalEntry[];
} {
	return JSON.parse(
		readFileSync(join(folder, "meta", "_journal.json"), "utf8"),
	);
}

// Copies the shipped migrations that come before `tag`, to build a database
// in the schema it was written against.
export function migrationsBefore(target: string, tag: string): string {
	mkdirSync(join(target, "meta"), { recursive: true });
	const journal = readJournal(DEFAULT_MIGRATIONS_FOLDER);
	const end = journal.entries.findIndex((entry) => entry.tag === tag);
	if (end === -1) throw new Error(`migration ${tag} not found`);
	const entries = journal.entries.slice(0, end);
	for (const entry of entries) {
		copyFileSync(
			join(DEFAULT_MIGRATIONS_FOLDER, `${entry.tag}.sql`),
			join(target, `${entry.tag}.sql`),
		);
	}
	writeFileSync(
		join(target, "meta", "_journal.json"),
		JSON.stringify({ ...journal, entries }),
	);
	return target;
}
