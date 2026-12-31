import { randomUUID } from "node:crypto";
import type {
	CompactionPart,
	ContentPart,
	GenerationEventData,
	GenerationUsage,
	JsonValue,
	LlmPartType,
	ProviderMetadata,
	ReasoningPart,
	SourcePart,
	TextPart,
	ToolCallPart,
	ToolResultPart,
} from "@caw/shared";
import { elidedPartKeys } from "../context/elide.ts";
import {
	type LlmCallRecord,
	sumUsage,
	type ToolRunRecord,
} from "../db/generation-records.ts";
import type { LlmStream } from "../llm/types.ts";
import type { GenerationEventBuffer } from "./events.ts";
import type { GenerationRecorder } from "./recorder.ts";
import { maxSourceTurn } from "./source-ids.ts";
import type { GenerationProgress, RecordedLlmCall } from "./types.ts";

type StreamedPart = TextPart | ReasoningPart;

type ChangeRecorder = Pick<
	GenerationRecorder,
	"contentChanged" | "llmCallChanged" | "toolRunChanged"
>;

export function newToolCallId(prefix: string): string {
	return `${prefix}_${randomUUID().replaceAll("-", "")}`;
}

// What one generation has output so far, changed only through its methods
// (but the recorder itself closes the LLM calls left open at the end). Every
// change is told to the recorder first and then sent as an event, if it has
// one.
export class GenerationOutput implements GenerationProgress {
	readonly #parts: ContentPart[] = [];
	readonly #llmCalls: RecordedLlmCall[] = [];
	readonly #toolRuns: ToolRunRecord[] = [];
	// The IDs of the tool calls in the input messages and the output.
	readonly #toolCallIds = new Set<string>();
	#nextSourceTurn = 0;
	readonly #recorder: ChangeRecorder;
	readonly #buffer: GenerationEventBuffer;

	constructor(recorder: ChangeRecorder, buffer: GenerationEventBuffer) {
		this.#recorder = recorder;
		this.#buffer = buffer;
	}

	get parts(): readonly ContentPart[] {
		return this.#parts;
	}

	get llmCalls(): readonly RecordedLlmCall[] {
		return this.#llmCalls;
	}

	get toolRuns(): readonly ToolRunRecord[] {
		return this.#toolRuns;
	}

	// Adds a complete part and returns its position.
	addPart(
		part: ToolCallPart | ToolResultPart | SourcePart | CompactionPart,
	): number {
		const index = this.#parts.length;
		this.#parts.push(part);
		if (part.type === "tool-call") this.#toolCallIds.add(part.toolCallId);
		this.#recorder.contentChanged();
		this.#buffer.push({ type: "part", index, part: structuredClone(part) });
		return index;
	}

	// Adds an empty part to be streamed and returns its position.
	startPart(partType: LlmPartType): number {
		const index = this.#parts.length;
		this.#parts.push({ type: partType, text: "" });
		this.#recorder.contentChanged();
		this.#buffer.push({ type: "part-start", index, partType });
		return index;
	}

	// Ignored, like endPart, when the part at the position is not a streamed one.
	appendText(index: number, text: string): void {
		const part = this.#streamedPart(index);
		if (part === undefined) return;
		part.text += text;
		this.#recorder.contentChanged();
		this.#buffer.push({ type: "delta", index, text });
	}

	endPart(index: number, providerMetadata: ProviderMetadata | undefined): void {
		const part = this.#streamedPart(index);
		if (part === undefined) return;
		if (providerMetadata === undefined) {
			this.#buffer.push({ type: "part-end", index });
			return;
		}
		part.providerMetadata = providerMetadata;
		this.#recorder.contentChanged();
		this.#buffer.push({ type: "part-end", index, providerMetadata });
	}

	#streamedPart(index: number): StreamedPart | undefined {
		const part = this.#parts[index];
		return part?.type === "text" || part?.type === "reasoning"
			? part
			: undefined;
	}

	// Takes the IDs among the input's parts, for uniqueToolCallId and
	// takeSourceTurn. Call it before anything is added to the output.
	reserveInputIds(parts: readonly ContentPart[]): void {
		for (const part of parts) {
			if (part.type === "tool-call") this.#toolCallIds.add(part.toolCallId);
		}
		this.#nextSourceTurn = maxSourceTurn(parts) + 1;
	}

	// The number that the IDs of a tool call's sources start with
	// (`sourceIdOf`), a new one each time.
	takeSourceTurn(): number {
		return this.#nextSourceTurn++;
	}

	// The received ID, or a new one when another call has it: some servers
	// number the calls of each response anew (call_0), while calls and results
	// are matched by ID.
	uniqueToolCallId(received: string): string {
		return this.#toolCallIds.has(received) ? newToolCallId("call") : received;
	}

	// Returns the call's number.
	startLlmCall(call: Pick<LlmCallRecord, "startedAt" | "context">): number {
		const index = this.#llmCalls.length;
		const elidedToolResults = elidedPartKeys(call.context).size;
		this.#llmCalls.push({
			record: { ...call, elidedToolResults, outputStart: this.#parts.length },
			stream: undefined,
		});
		this.#recorder.llmCallChanged(index);
		this.#buffer.push({
			type: "llm-call-start",
			call: index,
			elidedToolResults,
		});
		return index;
	}

	// The recorder reads the call's raw data from the stream.
	setLlmStream(index: number, stream: LlmStream): void {
		this.#llmCall(index).stream = stream;
	}

	setUsage(
		index: number,
		usage: GenerationUsage,
		providerUsage: JsonValue | undefined,
	): void {
		const { record } = this.#llmCall(index);
		record.usage = usage;
		if (providerUsage !== undefined) record.providerUsage = providerUsage;
		this.#recorder.llmCallChanged(index);
		this.#buffer.push({
			type: "usage",
			usage: sumUsage(this.#llmCalls.map((call) => call.record.usage)) ?? {},
		});
	}

	setFinishReason(index: number, finishReason: string): void {
		this.#llmCall(index).record.finishReason = finishReason;
		this.#recorder.llmCallChanged(index);
	}

	endLlmCall(index: number, finishedAt: number): void {
		const { record } = this.#llmCall(index);
		record.finishedAt = finishedAt;
		record.outputEnd = this.#parts.length;
		this.#recorder.llmCallChanged(index);
	}

	// Only an event: retries are recorded with the raw data.
	retrying(event: Extract<GenerationEventData, { type: "retrying" }>): void {
		this.#buffer.push(event);
	}

	#llmCall(index: number): RecordedLlmCall {
		const call = this.#llmCalls[index];
		if (call === undefined) throw new Error(`LLM call ${index} is missing`);
		return call;
	}

	// Returns the run's number.
	startToolRun(run: ToolRunRecord): number {
		const seq = this.#toolRuns.length;
		this.#toolRuns.push(run);
		this.#recorder.toolRunChanged(seq);
		return seq;
	}

	updateToolRun(
		seq: number,
		change: Pick<ToolRunRecord, "finishedAt" | "isError" | "resultPart">,
	): void {
		const run = this.#toolRuns[seq];
		if (run === undefined) throw new Error(`Tool run ${seq} is missing`);
		Object.assign(run, change);
		this.#recorder.toolRunChanged(seq);
	}
}
