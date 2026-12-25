import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { GenerationAttempt, ModelContext } from "@caw/shared";
import { type Db, DEFAULT_MIGRATIONS_FOLDER } from "./database.ts";
import {
	getLlmCallContext,
	getLlmCalls,
	type LlmCall,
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

type DefaultedField = "outputStart" | "context" | "elidedToolResults";

export type TestLlmCall = Omit<LlmCallRecord, DefaultedField> &
	Partial<Pick<LlmCallRecord, DefaultedField>> & {
		attempts?: GenerationAttempt[];
	};

// Saves an LLM call with its attempts (from output part 0 with an empty
// context that elides nothing, unless given).
export function saveTestLlmCall(
	db: Db,
	generationId: string,
	call: number,
	{ attempts = [], ...record }: TestLlmCall,
): void {
	saveLlmCall(db, generationId, call, {
		outputStart: 0,
		context: EMPTY_MODEL_CONTEXT,
		elidedToolResults: 0,
		...record,
	});
	attempts.forEach((attempt, index) => {
		saveAttempt(db, generationId, { call, attempt: index }, attempt);
	});
}

// The LLM calls as `getLlmCalls` gives them, with their contexts.
export function getLlmCallsWithContext(
	db: Db,
	generationId: string,
): (LlmCall & Pick<LlmCallRecord, "context">)[] {
	return getLlmCalls(db, generationId).map((call) => {
		const context = getLlmCallContext(db, generationId, call.call);
		if (context === undefined) throw new Error(`no LLM call ${call.call}`);
		return { ...call, context };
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
