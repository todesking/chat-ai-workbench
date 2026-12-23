import { isDeepStrictEqual } from "node:util";
import type { Db } from "../db/database.ts";
import {
	appendResponseChunks,
	type LlmCallRecord,
	saveAttempt,
	saveLlmCall,
	saveRequestBody,
	saveToolRun,
	stepTotals,
	type ToolRunRecord,
} from "../db/generation-records.ts";
import { updateGeneration } from "../db/generations.ts";
import { getMessage, updateStreamingMessage } from "../db/messages.ts";
import type { Generation } from "../db/schema.ts";
import { errorMessage } from "../error-message.ts";
import type { LlmRawData, LlmStream } from "../llm/types.ts";
import type { Logger } from "../logger.ts";
import type { ContentPart, MessageContent } from "../shared/content.ts";
import type {
	GenerationAttempt,
	GenerationErrorInfo,
	ToolOptions,
} from "../shared/generation.ts";
import type { GenerationEventData } from "../shared/generation-events.ts";
import type { ProjectContext } from "../shared/projects.ts";
import { SAVE_FAILED_ERROR_CODE } from "./errors.ts";
import type { Outcome } from "./execution.ts";
import { saveTitle } from "./title.ts";

export type RecordedLlmCall = {
	record: LlmCallRecord;
	stream: LlmStream | undefined;
};

// The state of a running generation that the recorder saves.
export type GenerationProgress = {
	readonly parts: ContentPart[];
	readonly llmCalls: readonly RecordedLlmCall[];
	readonly toolRuns: readonly ToolRunRecord[];
};

type PendingRaw = { call: number; raw: LlmRawData };

type RawState = {
	savedRequestBody: string | undefined;
	// The attempts as last saved, without their chunks.
	savedAttempts: GenerationAttempt[];
	// The number of response chunks saved per attempt, always the first ones.
	savedChunks: number[];
	// The stream has ended and its raw data has been saved.
	final: boolean;
};

function attemptRecord({
	responseChunks: _,
	...attempt
}: LlmRawData["attempts"][number]): GenerationAttempt {
	return attempt;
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
	// Changes not yet written by the periodic flush; the calls and tool runs
	// by index.
	#contentDirty = false;
	readonly #dirtyCalls = new Set<number>();
	readonly #dirtyToolRuns = new Set<number>();
	// The calls whose row has been committed, which their attempts, raw data
	// and tool runs refer to.
	readonly #writtenCalls = new Set<number>();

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

	llmCallChanged(call: number): void {
		this.#dirtyCalls.add(call);
	}

	toolRunChanged(seq: number): void {
		this.#dirtyToolRuns.add(seq);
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

	// Writes the partial content, the changed calls and tool runs and the raw
	// data of the running calls.
	flush(progress: GenerationProgress): void {
		const pendingRaw = this.#pendingRaw(progress);
		this.#save(
			progress,
			[...this.#dirtyCalls],
			[...this.#dirtyToolRuns],
			pendingRaw,
		);
	}

	// Saves an LLM call that has ended, followed by tool runs, with the content
	// holding its output and its raw data (the last call is saved by finalize).
	closeLlmCall(progress: GenerationProgress, index: number): void {
		const call = progress.llmCalls[index];
		const state = this.#rawState(index);
		if (call?.stream === undefined || state.final) return;
		const pendingRaw = this.#takeRaw(index, call.stream);
		const calls = this.#dirtyCalls.has(index) ? [index] : [];
		try {
			this.#save(progress, calls, [], [pendingRaw]);
		} catch (error) {
			this.#logger.warn(
				`Failed to save generation ${this.#generation.id} call ${index}: ${errorMessage(error)}`,
			);
			return;
		}
		state.final = true;
	}

	// Writes the content if it changed, the given records and raw data in one
	// transaction. Nothing is counted as saved unless it commits, so a failed
	// save is written again by the next one.
	#save(
		progress: GenerationProgress,
		calls: readonly number[],
		toolRuns: readonly number[],
		pendingRaw: readonly PendingRaw[],
	): void {
		const messageId = this.#contentDirty ? this.#messageId : null;
		this.#db.transaction(() => {
			if (messageId !== null) {
				updateStreamingMessage(this.#db, messageId, {
					content: progress.parts,
				});
			}
			this.#writeRecords(progress, calls, toolRuns);
			for (const { call, raw } of pendingRaw) this.#writeRaw(call, raw);
		});
		this.#contentDirty = false;
		this.#recordsWritten(calls, toolRuns);
		for (const { call, raw } of pendingRaw) this.#rawSaved(call, raw);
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
		progress.llmCalls.forEach(({ record }, index) => {
			if (record.finishedAt !== undefined && record.outputEnd !== undefined) {
				return;
			}
			record.finishedAt ??= now;
			record.outputEnd ??= progress.parts.length;
			this.llmCallChanged(index);
		});
		const pendingRaw = this.#pendingRaw(progress);
		const calls = [...this.#dirtyCalls];
		const toolRuns = [...this.#dirtyToolRuns];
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
				this.#writeRecords(progress, calls, toolRuns);
				for (const { call, raw } of pendingRaw) this.#writeRaw(call, raw);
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
		this.#recordsWritten(calls, toolRuns);
		for (const { call, raw } of pendingRaw) this.#rawSaved(call, raw);
		const finalContent = messageId === null ? null : content;
		switch (outcome.status) {
			case "complete":
				return {
					type: "finished",
					...stepTotals(progress.llmCalls.map((call) => call.record)),
					content: finalContent,
				};
			case "aborted":
				return { type: "aborted", content: finalContent };
			case "error":
				return { type: "error", error: outcome.error, content: finalContent };
		}
	}

	// The raw data of the calls whose stream has not been saved to its end.
	#pendingRaw(progress: GenerationProgress): PendingRaw[] {
		const pending: PendingRaw[] = [];
		progress.llmCalls.forEach((call, index) => {
			if (this.#rawState(index).final || call.stream === undefined) return;
			pending.push(this.#takeRaw(index, call.stream));
		});
		return pending;
	}

	// Reads the call's raw data. A call never written is marked as changed, as
	// its raw data refers to its row.
	#takeRaw(index: number, stream: LlmStream): PendingRaw {
		if (!this.#writtenCalls.has(index)) this.llmCallChanged(index);
		return { call: index, raw: stream.raw() };
	}

	// Writes the given calls, then the given tool runs, which refer to them.
	// They stay marked as changed, for #recordsWritten to clear once the write
	// is committed.
	#writeRecords(
		progress: GenerationProgress,
		calls: readonly number[],
		toolRuns: readonly number[],
	): void {
		const id = this.#generation.id;
		for (const index of calls) {
			const call = progress.llmCalls[index];
			if (call !== undefined) saveLlmCall(this.#db, id, index, call.record);
		}
		for (const seq of toolRuns) {
			const run = progress.toolRuns[seq];
			if (run !== undefined) saveToolRun(this.#db, id, seq, run);
		}
	}

	#recordsWritten(calls: readonly number[], toolRuns: readonly number[]): void {
		for (const index of calls) {
			this.#dirtyCalls.delete(index);
			this.#writtenCalls.add(index);
		}
		for (const seq of toolRuns) this.#dirtyToolRuns.delete(seq);
	}

	#rawState(index: number): RawState {
		let state = this.#raw[index];
		if (state === undefined) {
			state = {
				savedRequestBody: undefined,
				savedAttempts: [],
				savedChunks: [],
				final: false,
			};
			this.#raw[index] = state;
		}
		return state;
	}

	// Writes what the call's raw data has gained since it was last saved: the
	// request body, the changed attempts and then their new chunks.
	// #rawSaved must follow once the write is committed, and only then.
	#writeRaw(call: number, raw: LlmRawData): void {
		const id = this.#generation.id;
		const { savedRequestBody, savedAttempts, savedChunks } =
			this.#rawState(call);
		if (raw.requestBody !== undefined && raw.requestBody !== savedRequestBody) {
			saveRequestBody(this.#db, id, { call, requestBody: raw.requestBody });
		}
		raw.attempts.forEach((attempt, index) => {
			const record = attemptRecord(attempt);
			if (!isDeepStrictEqual(savedAttempts[index], record)) {
				saveAttempt(this.#db, id, { call, attempt: index }, record);
			}
			const saved = savedChunks[index] ?? 0;
			if (attempt.responseChunks.length > saved) {
				appendResponseChunks(this.#db, id, {
					call,
					attempt: index,
					seq: saved,
					chunks: attempt.responseChunks.slice(saved),
				});
			}
		});
	}

	#rawSaved(call: number, raw: LlmRawData): void {
		const state = this.#rawState(call);
		if (raw.requestBody !== undefined) {
			state.savedRequestBody = raw.requestBody;
		}
		state.savedAttempts = raw.attempts.map(attemptRecord);
		state.savedChunks = raw.attempts.map(
			(attempt) => attempt.responseChunks.length,
		);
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
