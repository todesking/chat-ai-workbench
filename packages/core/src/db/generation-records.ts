import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";
import * as z from "zod";
import { type ModelContext, ModelContextSchema } from "../shared/context.ts";
import {
	type GenerationAttempt,
	GenerationAttemptSchema,
	type GenerationStep,
	type GenerationUsage,
	GenerationUsageSchema,
	type ResponseChunk,
	ResponseChunksSchema,
	type ToolRun,
} from "../shared/generation.ts";
import { type JsonValue, JsonValueSchema } from "../shared/json-value.ts";
import type { Db } from "./database.ts";
import {
	generationAttempts,
	generationLlmCalls,
	generationRequests,
	generationResponseChunks,
	generations,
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

export type LlmCall = LlmCallRecord & {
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

// The usage and the finish reason of a generation, which only its LLM calls
// hold.
export type StepTotals = {
	usage: GenerationUsage | null;
	finishReason: string | null;
};

// Takes the LLM calls in order (or the steps, whose LLM steps they are).
export function stepTotals(
	calls: readonly Pick<LlmCallRecord, "usage" | "finishReason">[],
): StepTotals {
	return {
		usage: sumUsage(calls.map((call) => call.usage)),
		finishReason: calls.at(-1)?.finishReason ?? null,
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
		totals.set(row.generationId, { usage, finishReason: row.finishReason });
	}
	return items.map((item) => ({
		...item,
		...(totals.get(item.id) ?? { usage: null, finishReason: null }),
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

// The LLM calls in order, each with its attempts.
export function getLlmCalls(db: Db, generationId: string): LlmCall[] {
	const attempts = db
		.select()
		.from(generationAttempts)
		.where(eq(generationAttempts.generationId, generationId))
		.orderBy(asc(generationAttempts.call), asc(generationAttempts.attempt))
		.all();
	return db
		.select()
		.from(generationLlmCalls)
		.where(eq(generationLlmCalls.generationId, generationId))
		.orderBy(asc(generationLlmCalls.call))
		.all()
		.map((row) => ({
			call: row.call,
			startedAt: row.startedAt,
			finishedAt: optional(row.finishedAt),
			finishReason: optional(row.finishReason),
			usage: usageFromRow(row),
			...(row.providerUsage == null
				? {}
				: { providerUsage: JsonValueSchema.parse(row.providerUsage) }),
			outputStart: row.outputStart,
			outputEnd: optional(row.outputEnd),
			context: ModelContextSchema.parse(row.context),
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
		.where(
			and(
				eq(generationLlmCalls.generationId, generationId),
				eq(generationLlmCalls.call, call),
			),
		)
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
		.where(
			and(
				eq(generationLlmCalls.generationId, generationId),
				eq(generationLlmCalls.call, call),
			),
		)
		.get();
	if (exists === undefined) return undefined;
	const request = db
		.select({ requestBody: generationRequests.requestBody })
		.from(generationRequests)
		.where(
			and(
				eq(generationRequests.generationId, generationId),
				eq(generationRequests.call, call),
			),
		)
		.get();
	const chunkRows = db
		.select({
			attempt: generationResponseChunks.attempt,
			chunks: generationResponseChunks.chunks,
		})
		.from(generationResponseChunks)
		.where(
			and(
				eq(generationResponseChunks.generationId, generationId),
				eq(generationResponseChunks.call, call),
			),
		)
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
		.where(
			and(
				eq(generationAttempts.generationId, generationId),
				eq(generationAttempts.call, call),
			),
		)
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

// When a step whose parts end at `ends` ended: with its last part, or with the
// generation when some tool run never ended (undefined while it runs).
function stepEnd(
	ends: readonly (number | undefined)[],
	generationEnd: number | undefined,
): number | undefined {
	let result: number | undefined;
	for (const end of ends) {
		if (end === undefined) return generationEnd;
		if (result === undefined || end > result) result = end;
	}
	return result;
}

function toolRunView(run: ToolRunRecord): ToolRun {
	return {
		toolCallId: run.toolCallId,
		toolName: run.toolName,
		startedAt: run.startedAt,
		finishedAt: run.finishedAt,
		isError: run.isError,
	};
}

// The steps of a generation as the API gives them: a prefetch step for the
// tool runs of the application, when there are some, then a step per LLM
// call with the tool runs it asked for.
export function generationSteps(
	calls: readonly LlmCall[],
	toolRuns: readonly StoredToolRun[],
	// When the generation finished (undefined while it runs).
	generationEnd: number | undefined,
): GenerationStep[] {
	const steps: GenerationStep[] = [];
	const appRuns = toolRuns.filter((run) => run.call === null);
	const first = appRuns[0];
	if (first !== undefined) {
		steps.push({
			kind: "prefetch",
			startedAt: first.startedAt,
			finishedAt: stepEnd(
				appRuns.map((run) => run.finishedAt),
				generationEnd,
			),
			attempts: [],
			toolRuns: appRuns.map(toolRunView),
		});
	}
	for (const call of calls) {
		const runs = toolRuns.filter((run) => run.call === call.call);
		steps.push({
			kind: "llm",
			startedAt: call.startedAt,
			finishedAt:
				call.finishedAt === undefined
					? undefined
					: stepEnd(
							[call.finishedAt, ...runs.map((run) => run.finishedAt)],
							generationEnd,
						),
			attempts: call.attempts,
			usage: call.usage,
			...(call.providerUsage === undefined
				? {}
				: { providerUsage: call.providerUsage }),
			finishReason: call.finishReason,
			toolRuns: runs.map(toolRunView),
		});
	}
	return steps;
}

export function getGenerationSteps(
	db: Db,
	generationId: string,
): GenerationStep[] {
	const generation = db
		.select({ finishedAt: generations.finishedAt })
		.from(generations)
		.where(eq(generations.id, generationId))
		.get();
	return generationSteps(
		getLlmCalls(db, generationId),
		getToolRuns(db, generationId),
		optional(generation?.finishedAt ?? null),
	);
}

export type StepRaw =
	| { kind: "prefetch" }
	| {
			kind: "llm";
			requestBody: string | undefined;
			// `t` from the step's start.
			responseChunks: ResponseChunk[];
	  };

// The raw data of a step of `generationSteps`, undefined when the step does
// not exist: the request body and the chunks of the LLM call's last attempt.
export function getGenerationStepRaw(
	db: Db,
	generationId: string,
	step: number,
): StepRaw | undefined {
	const hasPrefetch =
		db
			.select({ seq: generationToolRuns.seq })
			.from(generationToolRuns)
			.where(
				and(
					eq(generationToolRuns.generationId, generationId),
					isNull(generationToolRuns.call),
				),
			)
			.limit(1)
			.get() !== undefined;
	if (hasPrefetch && step === 0) return { kind: "prefetch" };
	const raw = getLlmCallRaw(db, generationId, hasPrefetch ? step - 1 : step);
	if (raw === undefined) return undefined;
	const start = raw.attempts[0]?.startedAt ?? 0;
	const last = raw.attempts.at(-1);
	return {
		kind: "llm",
		requestBody: raw.requestBody,
		responseChunks:
			last === undefined
				? []
				: last.responseChunks.map((chunk) => ({
						...chunk,
						t: chunk.t + last.startedAt - start,
					})),
	};
}
