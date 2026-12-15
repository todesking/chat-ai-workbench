import type { Db } from "../db/database.ts";
import { RepositoryError } from "../db/errors.ts";
import { getGenerationSteps, stepTotals } from "../db/generation-steps.ts";
import { getGeneration } from "../db/generations.ts";
import { getMessageByGenerationId } from "../db/messages.ts";
import type { Generation } from "../db/schema.ts";
import type { GenerationEventData } from "../shared/generation-events.ts";
import {
	GenerationEventBuffer,
	type GenerationEventObserver,
} from "./events.ts";
import { INTERRUPTED_ERROR_CODE } from "./recovery.ts";

// The event buffers of running generations and of ones finished within the
// retention period.
export class GenerationEventHub {
	readonly #db: Db;
	readonly #retentionMs: number;
	readonly #buffers = new Map<string, GenerationEventBuffer>();
	readonly #retentionTimers = new Map<string, ReturnType<typeof setTimeout>>();

	constructor(db: Db, retentionMs: number) {
		this.#db = db;
		this.#retentionMs = retentionMs;
	}

	// Creates the buffer of a generation starting now, with its `started`
	// event.
	open(
		generation: Generation,
		messageId: string | null,
	): GenerationEventBuffer {
		const buffer = new GenerationEventBuffer();
		this.#buffers.set(generation.id, buffer);
		buffer.push({
			type: "started",
			generationId: generation.id,
			conversationId: generation.conversationId,
			purpose: generation.purpose,
			messageId,
		});
		return buffer;
	}

	// Keeps the buffer of a finished generation for the retention period.
	release(generationId: string): void {
		const timer = setTimeout(() => {
			this.#retentionTimers.delete(generationId);
			this.#buffers.delete(generationId);
		}, this.#retentionMs);
		timer.unref?.();
		this.#retentionTimers.set(generationId, timer);
	}

	// Without a live buffer (finished long ago, or run by an earlier server
	// process) a single event describing the stored final state is sent.
	// Throws RepositoryError(not_found) for unknown generations.
	subscribe(
		generationId: string,
		observer: GenerationEventObserver,
		after = 0,
	): () => void {
		const buffer = this.#buffers.get(generationId);
		if (buffer !== undefined) return buffer.subscribe(observer, after);
		const generation = getGeneration(this.#db, generationId);
		if (generation === undefined) {
			throw new RepositoryError(
				"not_found",
				`generation ${generationId} not found`,
			);
		}
		observer.onEvent({ ...finalStateEvent(this.#db, generation), seq: 0 });
		observer.onEnd();
		return () => {};
	}

	// Drops the buffers of deleted generations.
	forget(generationIds: readonly string[]): void {
		for (const id of generationIds) {
			const timer = this.#retentionTimers.get(id);
			if (timer !== undefined) clearTimeout(timer);
			this.#retentionTimers.delete(id);
			this.#buffers.delete(id);
		}
	}

	clear(): void {
		for (const timer of this.#retentionTimers.values()) clearTimeout(timer);
		this.#retentionTimers.clear();
		this.#buffers.clear();
	}
}

function finalStateEvent(db: Db, generation: Generation): GenerationEventData {
	const content = getMessageByGenerationId(db, generation.id)?.content ?? null;
	switch (generation.status) {
		case "complete":
			return {
				type: "finished",
				...stepTotals(getGenerationSteps(db, generation.id)),
				content,
			};
		case "aborted":
			return { type: "aborted", content };
		case "error":
			return {
				type: "error",
				error: generation.error ?? {
					code: "unknown",
					message: "Generation failed",
				},
				content,
			};
		case "running":
			return {
				type: "error",
				error: {
					code: INTERRUPTED_ERROR_CODE,
					message: "The generation is not running in this server",
				},
				content,
			};
	}
}
