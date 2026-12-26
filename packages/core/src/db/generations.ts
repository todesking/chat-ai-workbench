import {
	type GenerationErrorInfo,
	GenerationErrorInfoSchema,
	type GenerationPurpose,
	type GenerationSettings,
	GenerationSettingsSchema,
	type GenerationStatus,
	InputMessageIdsSchema,
	type MessageContent,
	MessageContentSchema,
	type ProjectContext,
	ProjectContextSchema,
	type ProviderSnapshot,
	ProviderSnapshotSchema,
	type ToolOptions,
	ToolOptionsSchema,
} from "@caw/shared";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { uuidv7 } from "../uuid.ts";
import {
	afterCursor,
	type CursorConditions,
	checkPageSize,
	toPage,
} from "./cursor.ts";
import type { Db } from "./database.ts";
import { RepositoryError } from "./errors.ts";
import { type StepTotals, withStepTotals } from "./generation-records.ts";
import {
	conversations,
	type Generation,
	generationAttempts,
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

// Throws RepositoryError not_found.
export function requireGeneration(db: Db, id: string): Generation {
	const generation = getGeneration(db, id);
	if (generation === undefined) {
		throw new RepositoryError("not_found", `generation ${id} not found`);
	}
	return generation;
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
				afterCursor(
					generations.startedAt,
					generations.id,
					options.cursor,
					conditions,
				),
			),
		)
		.orderBy(desc(generations.startedAt), desc(generations.id))
		.limit(limit + 1)
		.all();
	const page = toPage(rows, limit, conditions, (row) => row.startedAt);
	return {
		items: withStepTotals(db, page.items).map(
			({ conversationDeletedAt, ...row }) => ({
				...row,
				conversationDeleted: conversationDeletedAt !== null,
			}),
		),
		nextCursor: page.nextCursor,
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

// Returns the number of generations ended.
export function failRunningGenerations(
	db: Db,
	error: GenerationErrorInfo,
	finishedAt: number,
): number {
	return db
		.update(generations)
		.set({
			status: "error",
			error: GenerationErrorInfoSchema.parse(error),
			finishedAt,
		})
		.where(eq(generations.status, "running"))
		.returning({ id: generations.id })
		.all().length;
}
