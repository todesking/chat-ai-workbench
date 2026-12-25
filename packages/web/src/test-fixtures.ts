import type {
	ConversationDetail,
	ConversationSummary,
	GenerationSnapshot,
	GenerationSummary,
	LlmCall,
	Message,
	MessageGeneration,
	Project,
	ProjectDocument,
	ProjectDocumentDetail,
	ToolRun,
} from "./api/types.ts";

// The API's responses for tests. A test overrides what it is about, and passes
// every value that it checks instead of expecting a default: only what follows
// from the arguments may be relied on (such as the last message being the
// active leaf).

type MessageOverrides = Partial<Omit<Message, "id" | "role" | "generation">> & {
	// Stands for a `content` of one text part.
	text?: string;
};

type ReplyOverrides = MessageOverrides & {
	generation?: Partial<MessageGeneration> | null;
};

function replyGeneration(
	messageId: string,
	overrides: Partial<MessageGeneration>,
): MessageGeneration {
	const { status = "complete" } = overrides;
	return {
		id: `g-${messageId}`,
		provider: "provider-1",
		model: "model-1",
		status,
		usage: null,
		finishReason: status === "complete" ? "stop" : null,
		elidedToolResults: 0,
		error: null,
		...overrides,
	};
}

export const message = {
	user(
		id: string,
		{ text = `Text of ${id}`, ...overrides }: MessageOverrides = {},
	): Message {
		return {
			id,
			conversationId: "c1",
			parentId: null,
			role: "user",
			content: [{ type: "text", text }],
			createdAt: 1,
			aside: null,
			importedModel: null,
			generation: null,
			...overrides,
		};
	},

	// Written by the generation `g-<id>` unless another id is given, and without
	// content while that is running.
	reply(
		id: string,
		{ text, generation = {}, ...overrides }: ReplyOverrides = {},
	): Message {
		const empty = text === undefined && generation?.status === "running";
		return {
			...message.user(id, { text: text ?? `Text of ${id}` }),
			role: "assistant",
			...(empty ? { content: [] } : {}),
			generation: generation && replyGeneration(id, generation),
			...overrides,
		};
	},
};

export const conversation = {
	summary(
		id: string,
		overrides: Partial<ConversationSummary> = {},
	): ConversationSummary {
		return {
			id,
			title: `Conversation ${id}`,
			createdAt: 1,
			updatedAt: 1,
			deletedAt: null,
			projectId: null,
			source: null,
			running: false,
			unseenResult: null,
			...overrides,
		};
	},

	detail(
		id: string,
		{ messages = [], ...overrides }: Partial<ConversationDetail> = {},
	): ConversationDetail {
		return {
			...conversation.summary(id),
			activeLeafId: messages.at(-1)?.id ?? null,
			defaultSettings: null,
			messages,
			...overrides,
		};
	},

	// What creating or changing a conversation answers.
	withoutMessages(
		id: string,
		overrides: Partial<Omit<ConversationDetail, "messages">> = {},
	): Omit<ConversationDetail, "messages"> {
		const { messages: _, ...rest } = conversation.detail(id, overrides);
		return rest;
	},
};

export function llmCall(overrides: Partial<LlmCall> = {}): LlmCall {
	return {
		call: 0,
		startedAt: 1000,
		finishedAt: 2000,
		attempts: [{ startedAt: 1000, finishedAt: 2000, status: 200 }],
		usage: null,
		finishReason: "stop",
		outputStart: 0,
		outputEnd: 1,
		...overrides,
	};
}

export function toolRun(overrides: Partial<ToolRun> = {}): ToolRun {
	return {
		call: 0,
		toolCallId: "tool-call-1",
		toolName: "tool_1",
		callPart: 0,
		resultPart: null,
		startedAt: 1000,
		finishedAt: null,
		isError: null,
		...overrides,
	};
}

export const generation = {
	summary(
		id: string,
		overrides: Partial<GenerationSummary> = {},
	): GenerationSummary {
		return {
			id,
			conversationId: "c1",
			conversationTitle: "Conversation c1",
			conversationDeleted: false,
			purpose: "reply",
			presetId: null,
			provider: "provider-1",
			model: "model-1",
			status: "complete",
			usage: null,
			finishReason: "stop",
			error: null,
			attemptCount: 1,
			startedAt: 1000,
			finishedAt: 2000,
			messageId: "a1",
			outputPreview: null,
			...overrides,
		};
	},

	// Its preset, provider and model are those of its settings.
	snapshot(
		id: string,
		{
			settings = { provider: "provider-1", model: "model-1" },
			...overrides
		}: Partial<GenerationSnapshot> = {},
	): GenerationSnapshot {
		return {
			id,
			conversationId: "c1",
			purpose: "reply",
			presetId: settings.presetId ?? null,
			provider: settings.provider,
			model: settings.model,
			settings,
			providerSnapshot: { type: "openai" },
			inputMessageIds: [],
			status: "complete",
			usage: null,
			finishReason: "stop",
			error: null,
			startedAt: 1000,
			finishedAt: 2000,
			messageId: "a1",
			previousGenerationId: null,
			previousVersionGenerationId: null,
			output: [],
			toolOptions: null,
			projectContext: null,
			llmCalls: [],
			toolRuns: [],
			...overrides,
		};
	},
};

export function project(id: string, overrides: Partial<Project> = {}): Project {
	return {
		id,
		name: `Project ${id}`,
		presetId: null,
		instructions: null,
		createdAt: 1,
		updatedAt: 1,
		lastActivityAt: 1,
		deletedAt: null,
		documentCount: 0,
		conversationCount: 0,
		...overrides,
	};
}

export const projectDocument = {
	summary(
		id: string,
		overrides: Partial<ProjectDocument> = {},
	): ProjectDocument {
		return {
			id,
			projectId: "pr1",
			name: `Document ${id}`,
			mediaType: "text/markdown",
			fileHash: `file-${id}`,
			textHash: `file-${id}`,
			chars: 1,
			editable: true,
			createdAt: 1,
			updatedAt: 1,
			...overrides,
		};
	},

	detail(
		id: string,
		{
			text = `Text of ${id}`,
			...overrides
		}: Partial<ProjectDocumentDetail> = {},
	): ProjectDocumentDetail {
		return {
			...projectDocument.summary(id, { chars: text.length }),
			text,
			...overrides,
		};
	},
};
