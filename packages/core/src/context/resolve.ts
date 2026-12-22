import type { Db } from "../db/database.ts";
import { getLlmCallContext } from "../db/generation-records.ts";
import { getGeneration } from "../db/generations.ts";
import { getMessageByGenerationId, getMessages } from "../db/messages.ts";
import type { Generation } from "../db/schema.ts";
import type { MessageContent } from "../shared/content.ts";
import type {
	ModelContext,
	ResolvedContextMessage,
	ResolvedModelContext,
} from "../shared/context.ts";
import { type ContextPartReader, resolveContextPart } from "./render.ts";

export function resolveModelContext(
	context: ModelContext,
	reader: ContextPartReader,
): ResolvedModelContext {
	return {
		system: context.system.map((section) => ({ ...section })),
		tools: context.tools.map((tool) => ({ ...tool })),
		...(context.toolChoice === undefined
			? {}
			: { toolChoice: context.toolChoice }),
		messages: context.messages.map(
			(message): ResolvedContextMessage => ({
				role: message.role,
				messageId:
					message.parts.flatMap(({ ref }) =>
						"message" in ref ? [ref.message] : [],
					)[0] ?? null,
				parts: message.parts.map((part) => ({
					ref: part.ref,
					...(part.treatment === undefined
						? {}
						: { treatment: part.treatment }),
					part: resolveContextPart(part, reader) ?? null,
				})),
			}),
		),
	};
}

// Reads the parts a stored context refers to: message parts from the
// messages as stored, output parts from the generation's output or, while it
// has none, from the content of the message it writes.
export type StoredContextReader = ContextPartReader & {
	// The generation's output as `outputPart` reads it; undefined when there is
	// neither an output nor a message.
	output(): MessageContent | undefined;
};

export function storedContextReader(
	db: Db,
	generation: Pick<Generation, "id" | "output">,
	context: ModelContext,
): StoredContextReader {
	const ids = context.messages.flatMap((message) =>
		message.parts.flatMap(({ ref }) => ("message" in ref ? [ref.message] : [])),
	);
	const contents = new Map(
		getMessages(db, ids).map((message) => [message.id, message.content]),
	);
	let read = false;
	let output: MessageContent | undefined;
	const outputContent = () => {
		if (!read) {
			output =
				generation.output ??
				getMessageByGenerationId(db, generation.id)?.content;
			read = true;
		}
		return output;
	};
	return {
		messagePart: (id, index) => contents.get(id)?.[index],
		outputPart: (index) => outputContent()?.[index],
		output: outputContent,
	};
}

// The context of a stored LLM call with its references resolved (see
// `storedContextReader`). Undefined when the generation or the call does not
// exist.
export function getResolvedLlmCallContext(
	db: Db,
	generationId: string,
	call: number,
): ResolvedModelContext | undefined {
	const generation = getGeneration(db, generationId);
	if (generation === undefined) return undefined;
	const context = getLlmCallContext(db, generationId, call);
	if (context === undefined) return undefined;
	return resolveModelContext(
		context,
		storedContextReader(db, generation, context),
	);
}
