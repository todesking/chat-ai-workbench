import type { Db } from "../db/database.ts";
import {
	appendResponseChunks,
	saveRequestBody,
	updateGeneration,
} from "../db/generations.ts";
import { getMessage, updateStreamingMessage } from "../db/messages.ts";
import type { Generation } from "../db/schema.ts";
import { errorMessage } from "../error-message.ts";
import type { LlmRawData, LlmStream } from "../llm/types.ts";
import type { Logger } from "../logger.ts";
import type {
	GenerationErrorInfo,
	GenerationEventData,
} from "../shared/generation-events.ts";
import type {
	ContentPart,
	GenerationStep,
	GenerationUsage,
	MessageContent,
} from "../shared/json.ts";
import { SAVE_FAILED_ERROR_CODE } from "./errors.ts";
import type { Outcome } from "./execution.ts";
import { saveTitle } from "./title.ts";

export type RecordedStep = {
	record: GenerationStep;
	stream: LlmStream | undefined;
};

// The state of a running generation that the recorder saves.
export type GenerationProgress = {
	readonly parts: ContentPart[];
	readonly steps: readonly RecordedStep[];
};

type RawState = {
	savedRequestBody: string | undefined;
	// The number of response chunks saved, always the first ones of the stream.
	savedChunks: number;
	// The stream has ended and its raw data has been saved.
	final: boolean;
};

// Numeric fields are summed; `raw` and other non-numeric values are left
// to the step records.
export function sumUsage(
	usages: readonly (GenerationUsage | undefined)[],
): GenerationUsage | null {
	let total: Record<string, number> | null = null;
	for (const usage of usages) {
		if (usage === undefined) continue;
		total ??= {};
		for (const [key, value] of Object.entries(usage)) {
			if (key === "raw" || typeof value !== "number") continue;
			total[key] = (total[key] ?? 0) + value;
		}
	}
	return total;
}

export type GenerationRecorderOptions = {
	db: Db;
	generation: Generation;
	// The assistant message the generation writes (null for title generations).
	messageId: string | null;
	// For title generations: the conversation's title when the generation
	// started; the result is saved only if it is unchanged.
	titleBefore?: string | null;
	now: () => number;
	logger: Logger;
};

// Saves the progress and the result of one generation.
export class GenerationRecorder {
	readonly #db: Db;
	readonly #generation: Generation;
	readonly #messageId: string | null;
	readonly #titleBefore: string | null;
	readonly #now: () => number;
	readonly #logger: Logger;
	readonly #raw: RawState[] = [];
	// Changes not yet written by the periodic flush.
	#contentDirty = false;
	#stepsDirty = false;

	constructor(options: GenerationRecorderOptions) {
		this.#db = options.db;
		this.#generation = options.generation;
		this.#titleBefore = options.titleBefore ?? null;
		this.#messageId = options.messageId;
		this.#now = options.now;
		this.#logger = options.logger;
	}

	contentChanged(): void {
		this.#contentDirty = true;
	}

	stepsChanged(): void {
		this.#stepsDirty = true;
	}

	// Flushes every `intervalMs` until the returned function is called.
	flushPeriodically(
		progress: GenerationProgress,
		intervalMs: number,
	): () => void {
		const timer = setInterval(() => {
			try {
				this.flush(progress);
			} catch (error) {
				this.#logger.warn(
					`Failed to save progress of generation ${this.#generation.id}: ${errorMessage(error)}`,
				);
			}
		}, intervalMs);
		timer.unref?.();
		return () => clearInterval(timer);
	}

	// Writes the partial content, the step records and the raw data of the
	// running step.
	flush(progress: GenerationProgress): void {
		if (this.#contentDirty && this.#messageId !== null) {
			updateStreamingMessage(this.#db, this.#messageId, {
				content: progress.parts,
			});
			this.#contentDirty = false;
		}
		progress.steps.forEach((step, index) => {
			const state = this.#rawState(index);
			if (state.final || step.stream === undefined) return;
			const raw = step.stream.raw();
			if (raw.attempts.length !== step.record.attempts.length) {
				this.#stepsDirty = true;
			}
			step.record.attempts = raw.attempts;
			this.#writeRaw(index, raw);
			this.#rawSaved(index, raw);
		});
		if (this.#stepsDirty) {
			updateGeneration(this.#db, this.#generation.id, {
				steps: progress.steps.map((step) => step.record),
			});
			this.#stepsDirty = false;
		}
	}

	// Records the final attempts of a step followed by another and saves its
	// raw data (the last step is saved by finalize).
	closeStep(progress: GenerationProgress, index: number): void {
		const step = progress.steps[index];
		const state = this.#rawState(index);
		if (step?.stream === undefined || state.final) return;
		const raw = step.stream.raw();
		step.record.attempts = raw.attempts;
		this.#stepsDirty = true;
		try {
			this.#writeRaw(index, raw);
			this.#rawSaved(index, raw);
			state.final = true;
		} catch (error) {
			this.#logger.warn(
				`Failed to save the raw data of generation ${this.#generation.id} step ${index}: ${errorMessage(error)}`,
			);
		}
	}

	// Saves the result in one transaction and returns the terminal event that
	// matches what the database holds.
	finalize(
		progress: GenerationProgress,
		outcome: Outcome,
	): GenerationEventData {
		const generation = this.#generation;
		const messageId = this.#messageId;
		const content: MessageContent = structuredClone(progress.parts);
		const now = this.#now();
		const pendingRaw: { step: number; raw: LlmRawData }[] = [];
		progress.steps.forEach((step, index) => {
			step.record.finishedAt ??= now;
			if (this.#rawState(index).final || step.stream === undefined) return;
			const raw = step.stream.raw();
			step.record.attempts = raw.attempts;
			pendingRaw.push({ step: index, raw });
		});
		const steps = progress.steps.map((step) => step.record);
		try {
			this.#db.transaction(() => {
				// Written first: the message can no longer change once the
				// generation has finished.
				if (messageId !== null) {
					updateStreamingMessage(this.#db, messageId, { content });
				}
				updateGeneration(this.#db, generation.id, {
					status: outcome.status,
					usage: sumUsage(steps.map((step) => step.usage)),
					finishReason: steps.at(-1)?.finishReason ?? null,
					error: outcome.status === "error" ? outcome.error : null,
					attempts: steps.flatMap((step) => step.attempts),
					finishedAt: now,
					// Kept whatever the purpose, so that the generation record alone
					// holds the output (title generations store it unnormalized).
					output: content,
					steps,
				});
				for (const { step, raw } of pendingRaw) this.#writeRaw(step, raw);
				if (generation.purpose === "title" && outcome.status === "complete") {
					saveTitle(
						this.#db,
						generation.conversationId,
						progress.parts,
						this.#titleBefore,
					);
				}
			});
		} catch (error) {
			this.#logger.warn(
				`Failed to save the result of generation ${generation.id}: ${errorMessage(error)}`,
			);
			return this.#saveFailure(error);
		}
		for (const { step, raw } of pendingRaw) this.#rawSaved(step, raw);
		const finalContent = messageId === null ? null : content;
		switch (outcome.status) {
			case "complete":
				return {
					type: "finished",
					finishReason: steps.at(-1)?.finishReason ?? null,
					usage: sumUsage(steps.map((step) => step.usage)),
					content: finalContent,
				};
			case "aborted":
				return { type: "aborted", content: finalContent };
			case "error":
				return { type: "error", error: outcome.error, content: finalContent };
		}
	}

	#rawState(index: number): RawState {
		let state = this.#raw[index];
		if (state === undefined) {
			state = { savedRequestBody: undefined, savedChunks: 0, final: false };
			this.#raw[index] = state;
		}
		return state;
	}

	// Writes what the step's raw data has gained since it was last saved.
	// #rawSaved must follow once the write is committed, and only then.
	#writeRaw(index: number, raw: LlmRawData): void {
		const { requestBody, responseChunks } = raw;
		if (requestBody === undefined) return;
		const { savedRequestBody, savedChunks } = this.#rawState(index);
		if (requestBody !== savedRequestBody) {
			saveRequestBody(this.#db, this.#generation.id, {
				step: index,
				requestBody,
			});
		}
		if (responseChunks.length > savedChunks) {
			appendResponseChunks(this.#db, this.#generation.id, {
				step: index,
				seq: savedChunks,
				chunks: responseChunks.slice(savedChunks),
			});
		}
	}

	#rawSaved(index: number, raw: LlmRawData): void {
		if (raw.requestBody === undefined) return;
		const state = this.#rawState(index);
		state.savedRequestBody = raw.requestBody;
		state.savedChunks = raw.responseChunks.length;
	}

	// Stores only the error status and returns the content last saved, so that
	// the event matches what the database holds. If even that fails, recovery at
	// the next startup marks the generation as interrupted.
	#saveFailure(cause: unknown): GenerationEventData {
		const generation = this.#generation;
		const messageId = this.#messageId;
		const error: GenerationErrorInfo = {
			code: SAVE_FAILED_ERROR_CODE,
			message: `Failed to save the result of the generation: ${errorMessage(cause)}`,
		};
		let content: MessageContent | null = null;
		try {
			content = this.#db.transaction(() => {
				updateGeneration(this.#db, generation.id, {
					status: "error",
					error,
					finishedAt: this.#now(),
				});
				return messageId === null
					? null
					: (getMessage(this.#db, messageId)?.content ?? null);
			});
		} catch (minimalError) {
			this.#logger.warn(
				`Failed to save the error status of generation ${generation.id}: ${errorMessage(minimalError)}`,
			);
		}
		return { type: "error", error, content };
	}
}
