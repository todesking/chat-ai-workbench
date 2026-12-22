import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ModelContext } from "../shared/context.ts";
import type { GenerationAttempt } from "../shared/generation.ts";
import { type Db, DEFAULT_MIGRATIONS_FOLDER } from "./database.ts";
import {
	type LlmCallRecord,
	saveAttempt,
	saveLlmCall,
	saveToolRun,
	type ToolRunRecord,
} from "./generation-records.ts";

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

export const EMPTY_MODEL_CONTEXT: ModelContext = {
	system: [],
	tools: [],
	messages: [],
};

export type TestLlmCall = Omit<LlmCallRecord, "outputStart" | "context"> &
	Partial<Pick<LlmCallRecord, "outputStart" | "context">> & {
		attempts?: GenerationAttempt[];
	};

// Saves an LLM call with its attempts (from output part 0 with an empty
// context unless given).
export function saveTestLlmCall(
	db: Db,
	generationId: string,
	call: number,
	{ attempts = [], ...record }: TestLlmCall,
): void {
	saveLlmCall(db, generationId, call, {
		outputStart: 0,
		context: EMPTY_MODEL_CONTEXT,
		...record,
	});
	attempts.forEach((attempt, index) => {
		saveAttempt(db, generationId, { call, attempt: index }, attempt);
	});
}

export type TestToolRun = Omit<ToolRunRecord, "callPart"> &
	Partial<Pick<ToolRunRecord, "callPart">>;

// Saves the tool runs from `seq` 0 (each at the part of its position unless
// given).
export function saveTestToolRuns(
	db: Db,
	generationId: string,
	runs: readonly TestToolRun[],
): void {
	runs.forEach((run, seq) => {
		saveToolRun(db, generationId, seq, { callPart: seq, ...run });
	});
}
