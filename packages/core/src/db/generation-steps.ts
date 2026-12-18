import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";
import {
	type GenerationStep,
	type GenerationStepKind,
	GenerationStepSchema,
	type GenerationUsage,
	StepIndexSchema,
} from "../shared/generation.ts";
import { JsonValueSchema } from "../shared/json-value.ts";
import type { Db } from "./database.ts";
import {
	generationAttempts,
	generationSteps,
	generationToolRuns,
} from "./schema.ts";

const TOKEN_COUNTS = [
	"inputTokens",
	"outputTokens",
	"totalTokens",
	"reasoningTokens",
	"cachedInputTokens",
	"cacheWriteInputTokens",
] as const;

type UsageRow = Pick<
	typeof generationSteps.$inferSelect,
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

// The token counts summed over the steps that reported them. Null without any
// token count, as `withStepTotals` gives.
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

// The usage and the finish reason of a generation, which only its steps hold.
export type StepTotals = {
	usage: GenerationUsage | null;
	finishReason: string | null;
};

export function stepTotals(
	steps: readonly Pick<GenerationStep, "usage" | "finishReason">[],
): StepTotals {
	return {
		usage: sumUsage(steps.map((step) => step.usage)),
		finishReason: steps.at(-1)?.finishReason ?? null,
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
			generationId: generationSteps.generationId,
			inputTokens: sumOf(generationSteps.inputTokens),
			outputTokens: sumOf(generationSteps.outputTokens),
			totalTokens: sumOf(generationSteps.totalTokens),
			reasoningTokens: sumOf(generationSteps.reasoningTokens),
			cachedInputTokens: sumOf(generationSteps.cachedInputTokens),
			cacheWriteInputTokens: sumOf(generationSteps.cacheWriteInputTokens),
			finishReason: sql<
				string | null
			>`(select last.finish_reason from generation_steps last where last.generation_id = generation_steps.generation_id order by last.step desc limit 1)`,
		})
		.from(generationSteps)
		.where(
			inArray(
				generationSteps.generationId,
				items.map((item) => item.id),
			),
		)
		.groupBy(generationSteps.generationId)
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

// The kind of the step, undefined when it does not exist.
export function getGenerationStepKind(
	db: Db,
	generationId: string,
	step: number,
): GenerationStepKind | undefined {
	const row = db
		.select({ kind: generationSteps.kind })
		.from(generationSteps)
		.where(
			and(
				eq(generationSteps.generationId, generationId),
				eq(generationSteps.step, step),
			),
		)
		.get();
	return row?.kind;
}

// The steps in order, each with its attempts and tool runs.
export function getGenerationSteps(
	db: Db,
	generationId: string,
): GenerationStep[] {
	const attempts = db
		.select()
		.from(generationAttempts)
		.where(eq(generationAttempts.generationId, generationId))
		.orderBy(asc(generationAttempts.step), asc(generationAttempts.attempt))
		.all();
	const toolRuns = db
		.select()
		.from(generationToolRuns)
		.where(eq(generationToolRuns.generationId, generationId))
		.orderBy(asc(generationToolRuns.step), asc(generationToolRuns.position))
		.all();
	return db
		.select()
		.from(generationSteps)
		.where(eq(generationSteps.generationId, generationId))
		.orderBy(asc(generationSteps.step))
		.all()
		.map((row) => ({
			kind: row.kind,
			startedAt: row.startedAt,
			finishedAt: row.finishedAt ?? undefined,
			attempts: attempts
				.filter((attempt) => attempt.step === row.step)
				.map((attempt) => ({
					startedAt: attempt.startedAt,
					finishedAt: attempt.finishedAt ?? undefined,
					status: attempt.status ?? undefined,
					error: attempt.error ?? undefined,
				})),
			usage: usageFromRow(row),
			...(row.providerUsage == null
				? {}
				: { providerUsage: JsonValueSchema.parse(row.providerUsage) }),
			finishReason: row.finishReason ?? undefined,
			toolRuns: toolRuns
				.filter((run) => run.step === row.step)
				.map((run) => ({
					toolCallId: run.toolCallId,
					toolName: run.toolName,
					startedAt: run.startedAt,
					finishedAt: run.finishedAt ?? undefined,
					isError: run.isError ?? undefined,
				})),
		}));
}

// Adds the step, or replaces it along with its attempts and tool runs.
export function saveGenerationStep(
	db: Db,
	generationId: string,
	index: number,
	record: GenerationStep,
): void {
	const step = StepIndexSchema.parse(index);
	const { attempts, toolRuns, ...rest } = GenerationStepSchema.parse(record);
	const usage = rest.usage ?? {};
	const values = {
		kind: rest.kind,
		startedAt: rest.startedAt,
		finishedAt: rest.finishedAt ?? null,
		finishReason: rest.finishReason ?? null,
		inputTokens: usage.inputTokens ?? null,
		outputTokens: usage.outputTokens ?? null,
		totalTokens: usage.totalTokens ?? null,
		reasoningTokens: usage.reasoningTokens ?? null,
		cachedInputTokens: usage.cachedInputTokens ?? null,
		cacheWriteInputTokens: usage.cacheWriteInputTokens ?? null,
		providerUsage: rest.providerUsage ?? null,
	};
	db.transaction((tx) => {
		tx.insert(generationSteps)
			.values({ generationId, step, ...values })
			.onConflictDoUpdate({
				target: [generationSteps.generationId, generationSteps.step],
				set: values,
			})
			.run();
		tx.delete(generationAttempts)
			.where(
				and(
					eq(generationAttempts.generationId, generationId),
					eq(generationAttempts.step, step),
				),
			)
			.run();
		tx.delete(generationToolRuns)
			.where(
				and(
					eq(generationToolRuns.generationId, generationId),
					eq(generationToolRuns.step, step),
				),
			)
			.run();
		if (attempts.length > 0) {
			tx.insert(generationAttempts)
				.values(
					attempts.map((attempt, i) => ({
						...attempt,
						generationId,
						step,
						attempt: i,
					})),
				)
				.run();
		}
		if (toolRuns.length > 0) {
			tx.insert(generationToolRuns)
				.values(
					toolRuns.map((run, i) => ({
						...run,
						generationId,
						step,
						position: i,
					})),
				)
				.run();
		}
	});
}
