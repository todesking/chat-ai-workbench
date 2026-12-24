import type {
	ContentPart,
	ContextMessage,
	ContextPart,
	ContextTool,
	ContextToolChoice,
	GenerationPurpose,
	MessageRole,
	ModelContext,
	ProjectContext,
} from "@caw/shared";
import { pairedToolCallIds } from "../llm/messages.ts";
import { projectSystemSections } from "./project-system.ts";
import { TITLE_REQUEST } from "./title-request.ts";

export type ContextInputMessage = {
	id: string;
	role: MessageRole;
	content: readonly ContentPart[];
	// The ID of the provider that wrote the message; null when no generation
	// did.
	provider: string | null;
};

export type BuildContextInput = {
	purpose: GenerationPurpose;
	// The ID of the provider the context is sent to.
	provider: string;
	// The input messages, in the order of the generation's `inputMessageIds`.
	messages: readonly ContextInputMessage[];
	// The settings' own system prompt.
	system: string | undefined;
	projectContext: ProjectContext | null;
	// The tools the model may call.
	tools: readonly ContextTool[];
	// Used only when there are tools.
	toolChoice: ContextToolChoice;
	// Whether the provider the context is sent to runs the tool itself.
	hasHostedTool: (name: string) => boolean;
	// The definition of a tool the application runs, enabled or not.
	findTool: (name: string) => ContextTool | undefined;
	// Whether the settings' `extraBody` sets the request's `tools`, replacing
	// the definitions.
	toolsInExtraBody: boolean;
	// How many parts the generation has output so far.
	outputParts: number;
};

// Earlier reasoning and tool calls do not help to name the conversation and
// only cost input tokens.
function titlePart(part: ContentPart, ref: ContextPart["ref"]): ContextPart {
	return part.type === "text" || part.type === "file"
		? { ref }
		: { ref, treatment: { type: "omitted" } };
}

// Reasoning is encrypted or signed for the account it was made with, so
// another provider's is not sent. Nor are the calls another provider ran: only
// the one that ran them takes them back.
function isSentInReply(
	part: ContentPart,
	writtenBy: string | null,
	input: Pick<BuildContextInput, "provider" | "hasHostedTool">,
): boolean {
	switch (part.type) {
		case "reasoning":
			return writtenBy === null || writtenBy === input.provider;
		case "tool-call":
		case "tool-result":
			return (
				part.providerExecuted !== true ||
				(writtenBy === input.provider && input.hasHostedTool(part.toolName))
			);
		default:
			return true;
	}
}

// The names of the tools whose calls are sent, in the order they first occur,
// without those the provider ran, which need no definition.
function sentToolNames(
	inputs: readonly ContextInputMessage[],
	messages: readonly ContextMessage[],
): string[] {
	const names = inputs.flatMap(({ role, content }, index) => {
		if (role !== "assistant") return [];
		const parts = messages[index]?.parts;
		const sent = content.filter((_, i) => parts?.[i]?.treatment === undefined);
		const paired = pairedToolCallIds(sent);
		return sent.flatMap((part) =>
			part.type === "tool-call" &&
			part.providerExecuted !== true &&
			paired.has(part.toolCallId)
				? [part.toolName]
				: [],
		);
	});
	return [...new Set(names)];
}

// For a call of a tool the application does not have, e.g. an imported one.
function unknownTool(name: string): ContextTool {
	return {
		name,
		description: "A tool used earlier in the conversation.",
		inputSchema: { type: "object", properties: {} },
	};
}

export function buildModelContext(input: BuildContextInput): ModelContext {
	const isTitle = input.purpose === "title";
	const messages: ContextMessage[] = input.messages.map((message) => ({
		role: message.role,
		parts: message.content.map((part, index): ContextPart => {
			const ref = { message: message.id, part: index };
			if (isTitle) return titlePart(part, ref);
			return isSentInReply(part, message.provider, input)
				? { ref }
				: { ref, treatment: { type: "omitted" } };
		}),
	}));
	// Some providers refuse a history with calls of tools they were not given.
	// With the tools of `extraBody`, such as a provider's web search, the
	// definitions would be lost and the tool choice would turn those off.
	const historyTools =
		input.tools.length > 0 || input.toolsInExtraBody
			? []
			: sentToolNames(input.messages, messages).map(
					(name) => input.findTool(name) ?? unknownTool(name),
				);
	if (input.outputParts > 0) {
		messages.push({
			role: "assistant",
			parts: Array.from({ length: input.outputParts }, (_, output) => ({
				ref: { output },
			})),
		});
	}
	if (isTitle) {
		messages.push({
			role: "user",
			parts: [{ ref: { inline: { type: "text", text: TITLE_REQUEST } } }],
		});
	}
	const tools = [...input.tools, ...historyTools].map((tool) => ({ ...tool }));
	return {
		system: projectSystemSections(input.system, input.projectContext),
		tools,
		...(tools.length === 0
			? {}
			: {
					toolChoice: historyTools.length > 0 ? "none" : input.toolChoice,
				}),
		messages,
	};
}
