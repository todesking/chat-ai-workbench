import type {
	ContentPart,
	ContextPart,
	ContextPartRef,
	ContextTool,
	ContextToolChoice,
	ModelContext,
	SystemSection,
} from "@caw/shared";
import type { LlmMessage } from "../llm/types.ts";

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
	tools: ContextTool[];
	toolChoice?: ContextToolChoice;
};

export function renderSystem(
	sections: readonly SystemSection[],
): string | undefined {
	return sections.length === 0
		? undefined
		: sections.map((section) => section.text).join("\n\n");
}

// Tells the parts of a generation's contexts apart. Undefined for a part added
// by the application, which is not referred to.
export function contextPartKey(ref: ContextPartRef): string | undefined {
	if ("inline" in ref) return undefined;
	if ("output" in ref) return `output ${ref.output}`;
	return `${ref.message} ${ref.part}`;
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

// The part as sent; undefined when it is not sent (omitted, compacted or
// not found).
export function renderContextPart(
	part: ContextPart,
	reader: ContextPartReader,
): ContentPart | undefined {
	const { treatment } = part;
	if (treatment?.type === "omitted" || treatment?.type === "compacted") {
		return undefined;
	}
	const resolved = resolveContextPart(part, reader);
	if (resolved === undefined || treatment === undefined) return resolved;
	if (resolved.type === "tool-result") {
		const { body: _body, raw: _raw, sources: _sources, ...rest } = resolved;
		return { ...rest, output: treatment.placeholder };
	}
	return { type: "text", text: treatment.placeholder };
}

// Parts that `renderContextPart` leaves out are not sent, nor messages left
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
