import type {
	CompactionPart,
	GenerationEvent,
	GenerationStatus,
	GenerationUsage,
	SourcePart,
	ToolCallPart,
	ToolResultPart,
} from "@caw/shared";
import type {
	ContentPart,
	GenerationError,
	MessageContent,
} from "../../api/types.ts";

export type ToolPart = ToolCallPart | ToolResultPart;

export type LiveGeneration = {
	status: GenerationStatus;
	content: MessageContent;
	// Event part index -> position in `content`.
	partIndex: Record<number, number>;
	usage: GenerationUsage | null;
	// Null before the first LLM call.
	elidedToolResults: number | null;
	error: GenerationError | null;
	retrying: { attempt: number; delayMs: number; reason: string } | null;
};

export function initialLiveGeneration(): LiveGeneration {
	return {
		status: "running",
		content: [],
		partIndex: {},
		usage: null,
		elidedToolResults: null,
		error: null,
		retrying: null,
	};
}

function appendDelta(
	state: LiveGeneration,
	index: number,
	text: string,
): LiveGeneration {
	const position = state.partIndex[index];
	if (position === undefined) {
		const part: ContentPart = { type: "text", text };
		return {
			...state,
			content: [...state.content, part],
			partIndex: { ...state.partIndex, [index]: state.content.length },
		};
	}
	const content = state.content.map((part, i) =>
		i === position && (part.type === "text" || part.type === "reasoning")
			? { ...part, text: part.text + text }
			: part,
	);
	return { ...state, content };
}

// Puts a complete part at its index; an index past the end appends it.
function placePart(
	state: LiveGeneration,
	index: number,
	part: ToolPart | SourcePart | CompactionPart,
): LiveGeneration {
	const known = state.partIndex[index];
	const position = known ?? Math.min(index, state.content.length);
	const content =
		position < state.content.length
			? state.content.map((existing, i) => (i === position ? part : existing))
			: [...state.content, part];
	return {
		...state,
		retrying: null,
		content,
		partIndex: { ...state.partIndex, [index]: position },
	};
}

export function applyGenerationEvent(
	state: LiveGeneration,
	event: GenerationEvent,
): LiveGeneration {
	switch (event.type) {
		case "started":
			// A fresh subscription replays everything from the first event.
			return initialLiveGeneration();
		case "part-start":
			return {
				...state,
				retrying: null,
				content: [...state.content, { type: event.partType, text: "" }],
				partIndex: { ...state.partIndex, [event.index]: state.content.length },
			};
		case "delta":
			return { ...appendDelta(state, event.index, event.text), retrying: null };
		case "part-end":
			return state;
		case "llm-call-start":
			return { ...state, elidedToolResults: event.elidedToolResults };
		case "part":
			return placePart(state, event.index, event.part);
		case "usage":
			return { ...state, usage: event.usage };
		case "retrying":
			return {
				...state,
				retrying: {
					attempt: event.attempt,
					delayMs: event.delayMs,
					reason: event.reason,
				},
			};
		case "finished":
			return {
				...state,
				status: "complete",
				retrying: null,
				content: event.content ?? state.content,
				usage: event.usage ?? state.usage,
			};
		case "error":
			return {
				...state,
				status: "error",
				retrying: null,
				error: event.error,
				content: event.content ?? state.content,
			};
		case "aborted":
			return {
				...state,
				status: "aborted",
				retrying: null,
				content: event.content ?? state.content,
			};
	}
}
