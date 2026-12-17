import { and, desc, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import {
	type MessageContent,
	MessageContentSchema,
} from "../shared/content.ts";
import {
	ChunkSeqSchema,
	type GenerationErrorInfo,
	GenerationErrorInfoSchema,
	type GenerationPurpose,
	type GenerationStatus,
	InputMessageIdsSchema,
	type ProviderSnapshot,
	ProviderSnapshotSchema,
	type ResponseChunk,
	ResponseChunksSchema,
	StepIndexSchema,
	type ToolOptions,
	ToolOptionsSchema,
} from "../shared/generation.ts";
import {
	type ProjectContext,
	ProjectContextSchema,
} from "../shared/projects.ts";
import {
	type GenerationSettings,
	GenerationSettingsSchema,
} from "../shared/settings.ts";
import { uuidv7 } from "../uuid.ts";
import {
	type CursorConditions,
	checkPageSize,
	decodeCursor,
	encodeCursor,
} from "./cursor.ts";
import type { Db } from "./database.ts";
import { type StepTotals, withStepTotals } from "./generation-steps.ts";
import {
	conversations,
	type Generation,
	generationAttempts,
	generationRaw,
	generationRawChunks,
	generations,
	messages,
} from "./schema.ts";

export type CreateGenerationInput = {
	conversationId: string;
	purpose: GenerationPurpose;
	settings: GenerationSettings;
	providerSnapshot: ProviderSnapshot;
	inputMessageIds: string[];
	status?: GenerationStatus;
	now?: number;
};

// provider, model_id and preset_id are taken from the settings snapshot.
export function createGeneration(
	db: Db,
	input: CreateGenerationInput,
): Generation {
	const now = input.now ?? Date.now();
	const settings = GenerationSettingsSchema.parse(input.settings);
	return db
		.insert(generations)
		.values({
			id: uuidv7(now),
			conversationId: input.conversationId,
			purpose: input.purpose,
			presetId: settings.presetId ?? null,
			provider: settings.provider,
			model: settings.model,
			settings,
			providerSnapshot: ProviderSnapshotSchema.parse(input.providerSnapshot),
			inputMessageIds: InputMessageIdsSchema.parse(input.inputMessageIds),
			status: input.status ?? "running",
			startedAt: now,
		})
		.returning()
		.get();
}

export function getGeneration(db: Db, id: string): Generation | undefined {
	return db.select().from(generations).where(eq(generations.id, id)).get();
}

// What a message shows of the generation that wrote it.
export type MessageGeneration = Pick<
	Generation,
	"id" | "provider" | "model" | "status" | "error"
> &
	StepTotals;

// Unknown ids are skipped; the order is unspecified.
export function getMessageGenerations(
	db: Db,
	ids: readonly string[],
): MessageGeneration[] {
	if (ids.length === 0) return [];
	const rows = db
		.select({
			id: generations.id,
			provider: generations.provider,
			model: generations.model,
			status: generations.status,
			error: generations.error,
		})
		.from(generations)
		.where(inArray(generations.id, [...new Set(ids)]))
		.all();
	return withStepTotals(db, rows);
}

export type ListGenerationsOptions = {
	limit?: number;
	cursor?: string;
	conversationId?: string;
	purpose?: GenerationPurpose;
	status?: GenerationStatus;
	provider?: string;
	model?: string;
	// Generations of conversations in the trash are skipped unless this is set
	// or conversationId is given.
	includeDeleted?: boolean;
};

export type GenerationListItem = Pick<
	Generation,
	| "id"
	| "conversationId"
	| "purpose"
	| "presetId"
	| "provider"
	| "model"
	| "status"
	| "error"
	| "startedAt"
	| "finishedAt"
	| "output"
> &
	StepTotals & {
		conversationTitle: string | null;
		conversationDeleted: boolean;
		attemptCount: number;
		// The assistant message the generation wrote (null for title generations).
		messageId: string | null;
	};

export type GenerationPage = {
	items: GenerationListItem[];
	nextCursor: string | undefined;
};

export const DEFAULT_GENERATION_PAGE_SIZE = 50;

// Ordered by started_at descending, with id as the tie-breaker.
export function listGenerations(
	db: Db,
	options: ListGenerationsOptions = {},
): GenerationPage {
	const limit = options.limit ?? DEFAULT_GENERATION_PAGE_SIZE;
	checkPageSize(limit);
	const conditions: CursorConditions = [
		"generations",
		options.conversationId,
		options.purpose,
		options.status,
		options.provider,
		options.model,
		options.includeDeleted === true,
	];
	const after =
		options.cursor === undefined
			? undefined
			: decodeCursor(options.cursor, conditions);
	const rows = db
		.select({
			id: generations.id,
			conversationId: generations.conversationId,
			purpose: generations.purpose,
			presetId: generations.presetId,
			provider: generations.provider,
			model: generations.model,
			status: generations.status,
			error: generations.error,
			startedAt: generations.startedAt,
			finishedAt: generations.finishedAt,
			output: generations.output,
			conversationTitle: conversations.title,
			conversationDeletedAt: conversations.deletedAt,
			attemptCount: sql<number>`(select count(*) from ${generationAttempts} where ${generationAttempts.generationId} = ${generations.id})`,
			messageId: sql<
				string | null
			>`(select ${messages.id} from ${messages} where ${messages.generationId} = ${generations.id} limit 1)`,
		})
		.from(generations)
		.innerJoin(conversations, eq(conversations.id, generations.conversationId))
		.where(
			and(
				options.conversationId === undefined
					? undefined
					: eq(generations.conversationId, options.conversationId),
				options.purpose === undefined
					? undefined
					: eq(generations.purpose, options.purpose),
				options.status === undefined
					? undefined
					: eq(generations.status, options.status),
				options.provider === undefined
					? undefined
					: eq(generations.provider, options.provider),
				options.model === undefined
					? undefined
					: eq(generations.model, options.model),
				options.includeDeleted || options.conversationId !== undefined
					? undefined
					: isNull(conversations.deletedAt),
				after === undefined
					? undefined
					: or(
							lt(generations.startedAt, after.key),
							and(
								eq(generations.startedAt, after.key),
								lt(generations.id, after.id),
							),
						),
			),
		)
		.orderBy(desc(generations.startedAt), desc(generations.id))
		.limit(limit + 1)
		.all();
	const items = withStepTotals(db, rows.slice(0, limit)).map(
		({ conversationDeletedAt, ...row }) => ({
			...row,
			conversationDeleted: conversationDeletedAt !== null,
		}),
	);
	const last = items.at(-1);
	return {
		items,
		nextCursor:
			rows.length > limit && last !== undefined
				? encodeCursor({ key: last.startedAt, id: last.id }, conditions)
				: undefined,
	};
}

export type UpdateGenerationInput = {
	status?: GenerationStatus;
	error?: GenerationErrorInfo | null;
	finishedAt?: number | null;
	output?: MessageContent | null;
	toolOptions?: ToolOptions | null;
	projectContext?: ProjectContext | null;
};

export function updateGeneration(
	db: Db,
	id: string,
	input: UpdateGenerationInput,
): Generation | undefined {
	const values: Partial<typeof generations.$inferInsert> = {};
	if (input.status !== undefined) values.status = input.status;
	if (input.error !== undefined) {
		values.error =
			input.error === null
				? null
				: GenerationErrorInfoSchema.parse(input.error);
	}
	if (input.finishedAt !== undefined) values.finishedAt = input.finishedAt;
	if (input.output !== undefined) {
		values.output =
			input.output === null ? null : MessageContentSchema.parse(input.output);
	}
	if (input.toolOptions !== undefined) {
		values.toolOptions =
			input.toolOptions === null
				? null
				: ToolOptionsSchema.parse(input.toolOptions);
	}
	if (input.projectContext !== undefined) {
		values.projectContext =
			input.projectContext === null
				? null
				: ProjectContextSchema.parse(input.projectContext);
	}
	if (Object.keys(values).length === 0) return getGeneration(db, id);
	return db
		.update(generations)
		.set(values)
		.where(eq(generations.id, id))
		.returning()
		.get();
}

// Called when the request body of the step is first known and when it changes.
export function saveRequestBody(
	db: Db,
	generationId: string,
	input: { step: number; requestBody: string },
): void {
	const step = StepIndexSchema.parse(input.step);
	const { requestBody } = input;
	db.insert(generationRaw)
		.values({ generationId, step, requestBody })
		.onConflictDoUpdate({
			target: [generationRaw.generationId, generationRaw.step],
			set: { requestBody },
		})
		.run();
}

export type AppendResponseChunksInput = {
	step: number;
	// The number of chunks of the step stored before these.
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
	const step = StepIndexSchema.parse(input.step);
	const seq = ChunkSeqSchema.parse(input.seq);
	const chunks = ResponseChunksSchema.parse(input.chunks);
	if (chunks.length === 0) return;
	db.insert(generationRawChunks)
		.values({ generationId, step, seq, chunks })
		.run();
}

export type GenerationRaw = {
	generationId: string;
	// The index of the LLM call within the generation, from 0.
	step: number;
	requestBody: string;
	responseChunks: ResponseChunk[];
};

export function getGenerationRaw(
	db: Db,
	generationId: string,
	step = 0,
): GenerationRaw | undefined {
	const raw = db
		.select()
		.from(generationRaw)
		.where(
			and(
				eq(generationRaw.generationId, generationId),
				eq(generationRaw.step, step),
			),
		)
		.get();
	if (raw === undefined) return undefined;
	const rows = db
		.select({ chunks: generationRawChunks.chunks })
		.from(generationRawChunks)
		.where(
			and(
				eq(generationRawChunks.generationId, generationId),
				eq(generationRawChunks.step, step),
			),
		)
		.orderBy(generationRawChunks.seq)
		.all();
	return { ...raw, responseChunks: rows.flatMap((row) => row.chunks) };
}
