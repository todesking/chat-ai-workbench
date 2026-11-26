import type {
	ContentPart,
	GenerationError,
	GenerationUsage,
	MessageContent,
} from "./api-types.ts";

type PartType = "text" | "reasoning";

// Mirrors the server's SSE payloads (`GET /api/generations/:id/events`).
export type GenerationEvent = { seq: number } & (
	| {
			type: "started";
			generationId: string;
			conversationId: string;
			messageId: string | null;
	  }
	| { type: "part-start"; index: number; partType: PartType }
	| { type: "delta"; index: number; text: string }
	| { type: "part-end"; index: number }
	| { type: "usage"; usage: GenerationUsage }
	| { type: "retrying"; attempt: number; delayMs: number; reason: string }
	| {
			type: "finished";
			finishReason: string | null;
			usage: GenerationUsage | null;
			content: MessageContent | null;
	  }
	| { type: "error"; error: GenerationError; content: MessageContent | null }
	| { type: "aborted"; content: MessageContent | null }
);

export type GenerationEventType = GenerationEvent["type"];

export const GENERATION_EVENT_TYPES: readonly GenerationEventType[] = [
	"started",
	"part-start",
	"delta",
	"part-end",
	"usage",
	"retrying",
	"finished",
	"error",
	"aborted",
];

export function isTerminalEvent(event: GenerationEvent): boolean {
	return (
		event.type === "finished" ||
		event.type === "error" ||
		event.type === "aborted"
	);
}

export type LiveStatus = "streaming" | "complete" | "error" | "aborted";

export type LiveGeneration = {
	status: LiveStatus;
	content: MessageContent;
	// Provider part index -> position in `content`.
	partIndex: Record<number, number>;
	usage: GenerationUsage | null;
	error: GenerationError | null;
	retrying: { attempt: number; delayMs: number; reason: string } | null;
};

export function initialLiveGeneration(): LiveGeneration {
	return {
		status: "streaming",
		content: [],
		partIndex: {},
		usage: null,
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
