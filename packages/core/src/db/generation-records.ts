import {
	type GenerationAttempt,
	GenerationAttemptSchema,
	type GenerationUsage,
	GenerationUsageSchema,
	type JsonValue,
	JsonValueSchema,
	type ModelContext,
	ModelContextSchema,
	type ResponseChunk,
	ResponseChunksSchema,
} from "@caw/shared";
import { and, asc, desc, eq, getTableColumns, inArray, sql } from "drizzle-orm";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";
import * as z from "zod";
import type { Db } from "./database.ts";
import {
	generationAttempts,
	generationLlmCalls,
	generationRequests,
	generationResponseChunks,
	generationToolRuns,
} from "./schema.ts";

// The records of a generation's work: its LLM calls (each with its request
// body and attempts, and the response chunks of each attempt) and its tool
// runs.

const IndexSchema = z.number().int().nonnegative();

// One LLM call. Values that were not reported (or not known yet) are unset.
export type LlmCallRecord = {
	startedAt: number;
	finishedAt?: number;
	finishReason?: string;
	usage?: GenerationUsage;
	// The usage as the provider returned it.
	providerUsage?: JsonValue;
	// The output parts the call wrote: [outputStart, outputEnd) in the
	// generation's output, outputEnd unset until the call ends.
	outputStart: number;
	outputEnd?: number;
	context: ModelContext;
	// How many tool results the context elides.
	elidedToolResults: number;
};

const LlmCallRecordSchema = z.strictObject({
	startedAt: z.number().int(),
	finishedAt: z.number().int().optional(),
	finishReason: z.string().optional(),
	usage: GenerationUsageSchema.optional(),
	providerUsage: JsonValueSchema.optional(),
	outputStart: IndexSchema,
	outputEnd: IndexSchema.optional(),
	context: ModelContextSchema,
	elidedToolResults: IndexSchema,
});

// One tool run.
export type ToolRunRecord = {
	// The LLM call that asked for it (null: run by the application).
	call: number | null;
	toolCallId: string;
	toolName: string;
	// The positions of its tool-call and tool-result parts in the generation's
	// output, resultPart unset until the result is added.
	callPart: number;
	resultPart?: number;
	startedAt: number;
	finishedAt?: number;
	isError?: boolean;
};

const ToolRunRecordSchema = z.strictObject({
	call: IndexSchema.nullable(),
	toolCallId: z.string(),
	toolName: z.string(),
	callPart: IndexSchema,
	resultPart: IndexSchema.optional(),
	startedAt: z.number().int(),
	finishedAt: z.number().int().optional(),
	isError: z.boolean().optional(),
});

export type LlmCall = Omit<LlmCallRecord, "context"> & {
	call: number;
	attempts: GenerationAttempt[];
};

export type StoredToolRun = ToolRunRecord & { seq: number };

const TOKEN_COUNTS = [
	"inputTokens",
	"outputTokens",
	"totalTokens",
	"reasoningTokens",
	"cachedInputTokens",
	"cacheWriteInputTokens",
] as const;

type UsageRow = Pick<
	typeof generationLlmCalls.$inferSelect,
	(typeof TOKEN_COUNTS)[number]
>;

function usageFromRow(row: UsageRow): GenerationUsage | undefined {
	const usage: GenerationUsage = {};
	for (const key of TOKEN_COUNTS) {
		const value = row[key];
		if (value !== null) usage[key] = value;
	}
	return Object.keys(usage).length === 0 ? undefined : usage;
}

// The token counts summed over the LLM calls that reported them. Null without
// any token count, as `withStepTotals` gives.
export function sumUsage(
	usages: readonly (GenerationUsage | undefined)[],
): GenerationUsage | null {
	let total: GenerationUsage | null = null;
	for (const usage of usages) {
		if (usage === undefined) continue;
		for (const key of TOKEN_COUNTS) {
			const value = usage[key];
			if (value === undefined) continue;
			total ??= {};
			total[key] = (total[key] ?? 0) + value;
		}
	}
	return total;
}

// What only the LLM calls of a generation hold: the usage of all of them, and
// the finish reason and the number of elided tool results of the last one.
export type StepTotals = {
	usage: GenerationUsage | null;
	finishReason: string | null;
	elidedToolResults: number;
};

// Takes the LLM calls in order.
export function stepTotals(
	calls: readonly Pick<
		LlmCallRecord,
		"usage" | "finishReason" | "elidedToolResults"
	>[],
): StepTotals {
	return {
		usage: sumUsage(calls.map((call) => call.usage)),
		finishReason: calls.at(-1)?.finishReason ?? null,
		elidedToolResults: calls.at(-1)?.elidedToolResults ?? 0,
	};
}

// Adds the totals to each generation with one aggregate query for all of them,
// with the meaning of `stepTotals`.
export function withStepTotals<T extends { id: string }>(
	db: Db,
	items: readonly T[],
): (T & StepTotals)[] {
	if (items.length === 0) return [];
	const rows = db
		.select({
			generationId: generationLlmCalls.generationId,
			inputTokens: sumOf(generationLlmCalls.inputTokens),
			outputTokens: sumOf(generationLlmCalls.outputTokens),
			totalTokens: sumOf(generationLlmCalls.totalTokens),
			reasoningTokens: sumOf(generationLlmCalls.reasoningTokens),
			cachedInputTokens: sumOf(generationLlmCalls.cachedInputTokens),
			cacheWriteInputTokens: sumOf(generationLlmCalls.cacheWriteInputTokens),
			finishReason: sql<
				string | null
			>`(select last.finish_reason from generation_llm_calls last where last.generation_id = generation_llm_calls.generation_id order by last.call desc limit 1)`,
			elidedToolResults: sql<number>`(select last.elided_tool_results from generation_llm_calls last where last.generation_id = generation_llm_calls.generation_id order by last.call desc limit 1)`,
		})
		.from(generationLlmCalls)
		.where(
			inArray(
				generationLlmCalls.generationId,
				items.map((item) => item.id),
			),
		)
		.groupBy(generationLlmCalls.generationId)
		.all();
	const totals = new Map<string, StepTotals>();
	for (const row of rows) {
		let usage: GenerationUsage | null = null;
		for (const key of TOKEN_COUNTS) {
			const value = row[key];
			if (value === null) continue;
			usage ??= {};
			usage[key] = value;
		}
		totals.set(row.generationId, {
			usage,
			finishReason: row.finishReason,
			elidedToolResults: row.elidedToolResults,
		});
	}
	return items.map((item) => ({
		...item,
		...(totals.get(item.id) ?? stepTotals([])),
	}));
}

function sumOf(column: SQLiteColumn) {
	return sql<number | null>`sum(${column})`;
}

// Adds the LLM call or replaces its row (its attempts and raw data are kept).
export function saveLlmCall(
	db: Db,
	generationId: string,
	call: number,
	record: LlmCallRecord,
): void {
	const index = IndexSchema.parse(call);
	const parsed = LlmCallRecordSchema.parse(record);
	const usage = parsed.usage ?? {};
	const values = {
		startedAt: parsed.startedAt,
		finishedAt: parsed.finishedAt ?? null,
		finishReason: parsed.finishReason ?? null,
		inputTokens: usage.inputTokens ?? null,
		outputTokens: usage.outputTokens ?? null,
		totalTokens: usage.totalTokens ?? null,
		reasoningTokens: usage.reasoningTokens ?? null,
		cachedInputTokens: usage.cachedInputTokens ?? null,
		cacheWriteInputTokens: usage.cacheWriteInputTokens ?? null,
		providerUsage: parsed.providerUsage ?? null,
		outputStart: parsed.outputStart,
		outputEnd: parsed.outputEnd ?? null,
		context: parsed.context,
		elidedToolResults: parsed.elidedToolResults,
	};
	db.insert(generationLlmCalls)
		.values({ generationId, call: index, ...values })
		.onConflictDoUpdate({
			target: [generationLlmCalls.generationId, generationLlmCalls.call],
			set: values,
		})
		.run();
}

// Adds the attempt of the LLM call or replaces its row (its chunks are kept).
export function saveAttempt(
	db: Db,
	generationId: string,
	position: { call: number; attempt: number },
	record: GenerationAttempt,
): void {
	const call = IndexSchema.parse(position.call);
	const attempt = IndexSchema.parse(position.attempt);
	const parsed = GenerationAttemptSchema.parse(record);
	const values = {
		startedAt: parsed.startedAt,
		finishedAt: parsed.finishedAt ?? null,
		status: parsed.status ?? null,
		error: parsed.error ?? null,
	};
	db.insert(generationAttempts)
		.values({ generationId, call, attempt, ...values })
		.onConflictDoUpdate({
			target: [
				generationAttempts.generationId,
				generationAttempts.call,
				generationAttempts.attempt,
			],
			set: values,
		})
		.run();
}

// Adds the tool run or replaces its row.
export function saveToolRun(
	db: Db,
	generationId: string,
	seq: number,
	record: ToolRunRecord,
): void {
	const index = IndexSchema.parse(seq);
	const parsed = ToolRunRecordSchema.parse(record);
	const values = {
		call: parsed.call,
		toolCallId: parsed.toolCallId,
		toolName: parsed.toolName,
		callPart: parsed.callPart,
		resultPart: parsed.resultPart ?? null,
		startedAt: parsed.startedAt,
		finishedAt: parsed.finishedAt ?? null,
		isError: parsed.isError ?? null,
	};
	db.insert(generationToolRuns)
		.values({ generationId, seq: index, ...values })
		.onConflictDoUpdate({
			target: [generationToolRuns.generationId, generationToolRuns.seq],
			set: values,
		})
		.run();
}

// Called when the request body of the LLM call is first known and when it
// changes.
export function saveRequestBody(
	db: Db,
	generationId: string,
	input: { call: number; requestBody: string },
): void {
	const call = IndexSchema.parse(input.call);
	const { requestBody } = input;
	db.insert(generationRequests)
		.values({ generationId, call, requestBody })
		.onConflictDoUpdate({
			target: [generationRequests.generationId, generationRequests.call],
			set: { requestBody },
		})
		.run();
}

export type AppendResponseChunksInput = {
	call: number;
	attempt: number;
	// The number of chunks of the attempt stored before these.
	seq: number;
	chunks: ResponseChunk[];
};

// Adds one row and leaves the stored ones alone, so that saving repeatedly
// while streaming costs only what is new.
export function appendResponseChunks(
	db: Db,
	generationId: string,
	input: AppendResponseChunksInput,
): void {
	const call = IndexSchema.parse(input.call);
	const attempt = IndexSchema.parse(input.attempt);
	const seq = IndexSchema.parse(input.seq);
	const chunks = ResponseChunksSchema.parse(input.chunks);
	if (chunks.length === 0) return;
	db.insert(generationResponseChunks)
		.values({ generationId, call, attempt, seq, chunks })
		.run();
}

function optional<T>(value: T | null): T | undefined {
	return value ?? undefined;
}

function ofCall(
	table: { generationId: SQLiteColumn; call: SQLiteColumn },
	generationId: string,
	call: number,
) {
	return and(eq(table.generationId, generationId), eq(table.call, call));
}

function llmCallFromRow(
	row: Omit<typeof generationLlmCalls.$inferSelect, "context">,
): Omit<LlmCallRecord, "context"> {
	return {
		startedAt: row.startedAt,
		finishedAt: optional(row.finishedAt),
		finishReason: optional(row.finishReason),
		usage: usageFromRow(row),
		...(row.providerUsage == null
			? {}
			: { providerUsage: JsonValueSchema.parse(row.providerUsage) }),
		outputStart: row.outputStart,
		outputEnd: optional(row.outputEnd),
		elidedToolResults: row.elidedToolResults,
	};
}

// One LLM call without its attempts, undefined when it does not exist.
export function getLlmCall(
	db: Db,
	generationId: string,
	call: number,
): LlmCallRecord | undefined {
	const row = db
		.select()
		.from(generationLlmCalls)
		.where(ofCall(generationLlmCalls, generationId, call))
		.get();
	if (row === undefined) return undefined;
	return {
		...llmCallFromRow(row),
		context: ModelContextSchema.parse(row.context),
	};
}

// The LLM calls in order, each with its attempts. Their contexts, which grow
// with the conversation, are not read: `getLlmCallContext` gives them.
export function getLlmCalls(db: Db, generationId: string): LlmCall[] {
	const attempts = db
		.select()
		.from(generationAttempts)
		.where(eq(generationAttempts.generationId, generationId))
		.orderBy(asc(generationAttempts.call), asc(generationAttempts.attempt))
		.all();
	const { context: _, ...columns } = getTableColumns(generationLlmCalls);
	return db
		.select(columns)
		.from(generationLlmCalls)
		.where(eq(generationLlmCalls.generationId, generationId))
		.orderBy(asc(generationLlmCalls.call))
		.all()
		.map((row) => ({
			call: row.call,
			...llmCallFromRow(row),
			attempts: attempts
				.filter((attempt) => attempt.call === row.call)
				.map((attempt) => ({
					startedAt: attempt.startedAt,
					finishedAt: optional(attempt.finishedAt),
					status: optional(attempt.status),
					error: optional(attempt.error),
				})),
		}));
}

// The tool runs in the order they started.
export function getToolRuns(db: Db, generationId: string): StoredToolRun[] {
	return db
		.select()
		.from(generationToolRuns)
		.where(eq(generationToolRuns.generationId, generationId))
		.orderBy(asc(generationToolRuns.seq))
		.all()
		.map((row) => ({
			seq: row.seq,
			call: row.call,
			toolCallId: row.toolCallId,
			toolName: row.toolName,
			callPart: row.callPart,
			resultPart: optional(row.resultPart),
			startedAt: row.startedAt,
			finishedAt: optional(row.finishedAt),
			isError: optional(row.isError),
		}));
}

// The context of the LLM call as saved, undefined when the call does not
// exist.
export function getLlmCallContext(
	db: Db,
	generationId: string,
	call: number,
): ModelContext | undefined {
	const row = db
		.select({ context: generationLlmCalls.context })
		.from(generationLlmCalls)
		.where(ofCall(generationLlmCalls, generationId, call))
		.get();
	return row === undefined ? undefined : ModelContextSchema.parse(row.context);
}

// The context of the generation's last LLM call, undefined when it has none.
export function getLastLlmCallContext(
	db: Db,
	generationId: string,
): ModelContext | undefined {
	const row = db
		.select({ context: generationLlmCalls.context })
		.from(generationLlmCalls)
		.where(eq(generationLlmCalls.generationId, generationId))
		.orderBy(desc(generationLlmCalls.call))
		.limit(1)
		.get();
	return row === undefined ? undefined : ModelContextSchema.parse(row.context);
}

export type LlmCallRaw = {
	// Unset until recorded.
	requestBody: string | undefined;
	attempts: {
		startedAt: number;
		// `t` from the attempt's start.
		responseChunks: ResponseChunk[];
	}[];
};

// The raw data of the LLM call, undefined when the call does not exist.
export function getLlmCallRaw(
	db: Db,
	generationId: string,
	call: number,
): LlmCallRaw | undefined {
	const exists = db
		.select({ call: generationLlmCalls.call })
		.from(generationLlmCalls)
		.where(ofCall(generationLlmCalls, generationId, call))
		.get();
	if (exists === undefined) return undefined;
	const request = db
		.select({ requestBody: generationRequests.requestBody })
		.from(generationRequests)
		.where(ofCall(generationRequests, generationId, call))
		.get();
	const chunkRows = db
		.select({
			attempt: generationResponseChunks.attempt,
			chunks: generationResponseChunks.chunks,
		})
		.from(generationResponseChunks)
		.where(ofCall(generationResponseChunks, generationId, call))
		.orderBy(
			asc(generationResponseChunks.attempt),
			asc(generationResponseChunks.seq),
		)
		.all();
	const attempts = db
		.select({
			attempt: generationAttempts.attempt,
			startedAt: generationAttempts.startedAt,
		})
		.from(generationAttempts)
		.where(ofCall(generationAttempts, generationId, call))
		.orderBy(asc(generationAttempts.attempt))
		.all();
	return {
		requestBody: request?.requestBody,
		attempts: attempts.map((attempt) => ({
			startedAt: attempt.startedAt,
			responseChunks: chunkRows
				.filter((row) => row.attempt === attempt.attempt)
				.flatMap((row) => row.chunks),
		})),
	};
}
