import { projectSystemSections } from "../generation/project-context.ts";
import { TITLE_REQUEST } from "../generation/title.ts";
import type { ContentPart } from "../shared/content.ts";
import type {
	ContextMessage,
	ContextPart,
	ContextTool,
	ContextToolChoice,
	ModelContext,
} from "../shared/context.ts";
import type { MessageRole } from "../shared/conversation.ts";
import type { GenerationPurpose } from "../shared/generation.ts";
import type { ProjectContext } from "../shared/projects.ts";

export type ContextInputMessage = {
	id: string;
	role: MessageRole;
	content: readonly ContentPart[];
};

export type BuildContextInput = {
	purpose: GenerationPurpose;
	// The input messages, in the order of the generation's `inputMessageIds`.
	messages: readonly ContextInputMessage[];
	// The settings' own system prompt.
	system: string | undefined;
	projectContext: ProjectContext | null;
	tools: readonly ContextTool[];
	// Used only when there are tools.
	toolChoice: ContextToolChoice;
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

export function buildModelContext(input: BuildContextInput): ModelContext {
	const isTitle = input.purpose === "title";
	const messages: ContextMessage[] = input.messages.map((message) => ({
		role: message.role,
		parts: message.content.map((part, index) => {
			const ref = { message: message.id, part: index };
			return isTitle ? titlePart(part, ref) : { ref };
		}),
	}));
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
	const tools = input.tools.map((tool) => ({ ...tool }));
	return {
		system: projectSystemSections(input.system, input.projectContext),
		tools,
		...(tools.length === 0 ? {} : { toolChoice: input.toolChoice }),
		messages,
	};
}
