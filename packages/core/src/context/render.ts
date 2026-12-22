import type { LlmMessage, LlmTool, LlmToolChoice } from "../llm/types.ts";
import type { ContentPart } from "../shared/content.ts";
import type {
	ContextPart,
	ModelContext,
	SystemSection,
} from "../shared/context.ts";

// Resolves the references of a context; undefined for a part that is not
// found.
export type ContextPartReader = {
	messagePart(messageId: string, index: number): ContentPart | undefined;
	outputPart(index: number): ContentPart | undefined;
};

// What `streamLlm` is given of a context.
export type RenderedContext = {
	system: string | undefined;
	messages: LlmMessage[];
	tools: LlmTool[];
	toolChoice?: LlmToolChoice;
};

export function renderSystem(
	sections: readonly SystemSection[],
): string | undefined {
	return sections.length === 0
		? undefined
		: sections.map((section) => section.text).join("\n\n");
}

export function resolveContextPart(
	part: ContextPart,
	reader: ContextPartReader,
): ContentPart | undefined {
	const { ref } = part;
	if ("inline" in ref) return ref.inline;
	if ("output" in ref) return reader.outputPart(ref.output);
	return reader.messagePart(ref.message, ref.part);
}

// The part as sent; undefined when it is not sent (omitted or not found).
export function renderContextPart(
	part: ContextPart,
	reader: ContextPartReader,
): ContentPart | undefined {
	const { treatment } = part;
	if (treatment?.type === "omitted") return undefined;
	const resolved = resolveContextPart(part, reader);
	if (resolved === undefined || treatment === undefined) return resolved;
	if (resolved.type === "tool-result") {
		const { body: _body, raw: _raw, ...rest } = resolved;
		return { ...rest, output: treatment.placeholder };
	}
	return { type: "text", text: treatment.placeholder };
}

// Parts that are omitted or not found are not sent, nor messages left
// without parts (some providers reject empty messages).
export function renderModelContext(
	context: ModelContext,
	reader: ContextPartReader,
): RenderedContext {
	const messages = context.messages.flatMap((message): LlmMessage[] => {
		const content = message.parts.flatMap((part) => {
			const rendered = renderContextPart(part, reader);
			return rendered === undefined ? [] : [rendered];
		});
		return content.length === 0 ? [] : [{ role: message.role, content }];
	});
	return {
		system: renderSystem(context.system),
		messages,
		tools: context.tools.map((tool) => ({ ...tool })),
		...(context.toolChoice === undefined
			? {}
			: { toolChoice: context.toolChoice }),
	};
}
