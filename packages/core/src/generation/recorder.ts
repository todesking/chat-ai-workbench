import { isDeepStrictEqual } from "node:util";
import type { Db } from "../db/database.ts";
import { saveGenerationStep, stepTotals } from "../db/generation-steps.ts";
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
import type { ContentPart, MessageContent } from "../shared/content.ts";
import type {
	GenerationErrorInfo,
	GenerationStep,
	ToolOptions,
} from "../shared/generation.ts";
import type { GenerationEventData } from "../shared/generation-events.ts";
import type { ProjectContext } from "../shared/projects.ts";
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

type PendingRaw = { step: number; raw: LlmRawData };

type RawState = {
	savedRequestBody: string | undefined;
	// The number of response chunks saved, always the first ones of the stream.
	savedChunks: number;
	// The stream has ended and its raw data has been saved.
	final: boolean;
};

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
	// Changes not yet written by the periodic flush; the steps by index.
	#contentDirty = false;
	readonly #dirtySteps = new Set<number>();
	// The steps whose row has been committed, which their raw data refers to.
	readonly #writtenSteps = new Set<number>();

	constructor(options: GenerationRecorderOptions) {
		this.#db = options.db;
		this.#generation = options.generation;
		this.#titleBefore = options.titleBefore ?? null;
		this.#messageId = options.messageId;
		this.#now = options.now;
		this.#logger = options.logger;
	}

	// Saves what the generation was given at its start: the options the
	// enabled tools run with and the project context, once resolved.
	contextResolved(context: {
		toolOptions?: ToolOptions;
		projectContext?: ProjectContext;
	}): void {
		if (
			context.toolOptions === undefined &&
			context.projectContext === undefined
		) {
			return;
		}
		updateGeneration(this.#db, this.#generation.id, context);
	}

	contentChanged(): void {
		this.#contentDirty = true;
	}

	stepChanged(index: number): void {
		this.#dirtySteps.add(index);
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

	// Writes the partial content, the changed steps and the raw data of the
	// running steps in one transaction. Nothing is counted as saved unless it
	// commits, so a failed flush is written again by the next one.
	flush(progress: GenerationProgress): void {
		const messageId = this.#contentDirty ? this.#messageId : null;
		const pendingRaw: PendingRaw[] = [];
		progress.steps.forEach((step, index) => {
			if (this.#rawState(index).final || step.stream === undefined) return;
			pendingRaw.push(this.#takeRaw(index, step.record, step.stream));
		});
		const steps = [...this.#dirtySteps];
		this.#db.transaction(() => {
			if (messageId !== null) {
				updateStreamingMessage(this.#db, messageId, {
					content: progress.parts,
				});
			}
			this.#writeSteps(progress, steps);
			for (const { step, raw } of pendingRaw) this.#writeRaw(step, raw);
		});
		this.#contentDirty = false;
		this.#stepsWritten(steps);
		for (const { step, raw } of pendingRaw) this.#rawSaved(step, raw);
	}

	// Records the final attempts of a step followed by another and saves the
	// step with its raw data in one transaction (the last step is saved by
	// finalize).
	closeStep(progress: GenerationProgress, index: number): void {
		const step = progress.steps[index];
		const state = this.#rawState(index);
		if (step?.stream === undefined || state.final) return;
		const { raw } = this.#takeRaw(index, step.record, step.stream);
		const steps = this.#dirtySteps.has(index) ? [index] : [];
		try {
			this.#db.transaction(() => {
				this.#writeSteps(progress, steps);
				this.#writeRaw(index, raw);
			});
		} catch (error) {
			this.#logger.warn(
				`Failed to save the raw data of generation ${this.#generation.id} step ${index}: ${errorMessage(error)}`,
			);
			return;
		}
		this.#stepsWritten(steps);
		this.#rawSaved(index, raw);
		state.final = true;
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
		const pendingRaw: PendingRaw[] = [];
		progress.steps.forEach((step, index) => {
			if (step.record.finishedAt === undefined) {
				step.record.finishedAt = now;
				this.stepChanged(index);
			}
			if (this.#rawState(index).final || step.stream === undefined) return;
			pendingRaw.push(this.#takeRaw(index, step.record, step.stream));
		});
		const steps = [...this.#dirtySteps];
		try {
			this.#db.transaction(() => {
				// Written first: the message can no longer change once the
				// generation has finished.
				if (messageId !== null) {
					updateStreamingMessage(this.#db, messageId, { content });
				}
				updateGeneration(this.#db, generation.id, {
					status: outcome.status,
					error: outcome.status === "error" ? outcome.error : null,
					finishedAt: now,
					// Kept whatever the purpose, so that the generation record alone
					// holds the output (title generations store it unnormalized).
					output: content,
				});
				this.#writeSteps(progress, steps);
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
		this.#stepsWritten(steps);
		for (const { step, raw } of pendingRaw) this.#rawSaved(step, raw);
		const finalContent = messageId === null ? null : content;
		switch (outcome.status) {
			case "complete":
				return {
					type: "finished",
					...stepTotals(progress.steps.map((step) => step.record)),
					content: finalContent,
				};
			case "aborted":
				return { type: "aborted", content: finalContent };
			case "error":
				return { type: "error", error: outcome.error, content: finalContent };
		}
	}

	// Reads the step's raw data and takes its attempts into the record. A step
	// never written is marked as changed, as its raw data refers to its row.
	#takeRaw(
		index: number,
		record: GenerationStep,
		stream: LlmStream,
	): PendingRaw {
		const raw = stream.raw();
		if (!isDeepStrictEqual(record.attempts, raw.attempts)) {
			record.attempts = raw.attempts;
			this.stepChanged(index);
		}
		if (!this.#writtenSteps.has(index)) this.stepChanged(index);
		return { step: index, raw };
	}

	// Writes the given steps. They stay marked as changed, for #stepsWritten to
	// clear once the write is committed.
	#writeSteps(progress: GenerationProgress, indices: readonly number[]): void {
		for (const index of indices) {
			const step = progress.steps[index];
			if (step === undefined) continue;
			saveGenerationStep(this.#db, this.#generation.id, index, step.record);
		}
	}

	#stepsWritten(indices: readonly number[]): void {
		for (const index of indices) {
			this.#dirtySteps.delete(index);
			this.#writtenSteps.add(index);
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
