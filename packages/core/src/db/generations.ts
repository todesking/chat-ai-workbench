import { eq, inArray } from "drizzle-orm";
import {
	type GenerationSettings,
	GenerationSettingsSchema,
} from "../settings.ts";
import { uuidv7 } from "../uuid.ts";
import type { Db } from "./database.ts";
import {
	type GenerationAttempt,
	GenerationAttemptsSchema,
	type GenerationPurpose,
	type GenerationStatus,
	type GenerationUsage,
	GenerationUsageSchema,
	InputMessageIdsSchema,
	type ProviderSnapshot,
	ProviderSnapshotSchema,
	type ResponseChunk,
	ResponseChunksSchema,
} from "./json.ts";
import {
	type Generation,
	type GenerationRaw,
	generationRaw,
	generations,
} from "./schema.ts";

export type CreateGenerationInput = {
	conversationId: string;
	purpose: GenerationPurpose;
	settings: GenerationSettings;
	providerSnapshot: ProviderSnapshot;
	inputMessageIds: string[];
	status?: GenerationStatus;
	attempts?: GenerationAttempt[];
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
			modelId: settings.model,
			settings,
			providerSnapshot: ProviderSnapshotSchema.parse(input.providerSnapshot),
			inputMessageIds: InputMessageIdsSchema.parse(input.inputMessageIds),
			status: input.status ?? "running",
			startedAt: now,
			attempts: GenerationAttemptsSchema.parse(input.attempts ?? []),
		})
		.returning()
		.get();
}

export function getGeneration(db: Db, id: string): Generation | undefined {
	return db.select().from(generations).where(eq(generations.id, id)).get();
}

// Unknown ids are skipped; the order is unspecified.
export function getGenerations(db: Db, ids: readonly string[]): Generation[] {
	if (ids.length === 0) return [];
	return db
		.select()
		.from(generations)
		.where(inArray(generations.id, [...new Set(ids)]))
		.all();
}

export type UpdateGenerationInput = {
	status?: GenerationStatus;
	usage?: GenerationUsage | null;
	finishReason?: string | null;
	error?: string | null;
	attempts?: GenerationAttempt[];
	finishedAt?: number | null;
};

export function updateGeneration(
	db: Db,
	id: string,
	input: UpdateGenerationInput,
): Generation | undefined {
	const values: Partial<typeof generations.$inferInsert> = {};
	if (input.status !== undefined) values.status = input.status;
	if (input.usage !== undefined) {
		values.usage =
			input.usage === null ? null : GenerationUsageSchema.parse(input.usage);
	}
	if (input.finishReason !== undefined)
		values.finishReason = input.finishReason;
	if (input.error !== undefined) values.error = input.error;
	if (input.attempts !== undefined) {
		values.attempts = GenerationAttemptsSchema.parse(input.attempts);
	}
	if (input.finishedAt !== undefined) values.finishedAt = input.finishedAt;
	if (Object.keys(values).length === 0) return getGeneration(db, id);
	return db
		.update(generations)
		.set(values)
		.where(eq(generations.id, id))
		.returning()
		.get();
}

export type GenerationRawInput = {
	requestBody: string;
	responseChunks: ResponseChunk[];
};

// Overwrites the stored raw data; called repeatedly while streaming.
export function saveGenerationRaw(
	db: Db,
	generationId: string,
	input: GenerationRawInput,
): void {
	const responseChunks = ResponseChunksSchema.parse(input.responseChunks);
	db.insert(generationRaw)
		.values({ generationId, requestBody: input.requestBody, responseChunks })
		.onConflictDoUpdate({
			target: generationRaw.generationId,
			set: { requestBody: input.requestBody, responseChunks },
		})
		.run();
}

export function getGenerationRaw(
	db: Db,
	generationId: string,
): GenerationRaw | undefined {
	return db
		.select()
		.from(generationRaw)
		.where(eq(generationRaw.generationId, generationId))
		.get();
}
