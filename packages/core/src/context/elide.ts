import type { ContentPart, ContextMessage, ModelContext } from "@caw/shared";
import {
	type ContextPartReader,
	contextPartKey,
	resolveContextPart,
} from "./render.ts";
import { inputSizes, type SizeSource, totalInputSize } from "./tokens.ts";

// Sent instead of an elided tool result. Always the same, as a change to what
// was sent before makes the provider's prompt cache useless from there on.
export const ELIDED_TOOL_RESULT =
	"[This tool result was removed to save context. Call the tool again if you need it.]";

// How far the context is reduced once it exceeds the threshold, so that the
// calls after it leave what they send again unchanged for a while.
const TARGET_RATIO = 1 / 2;

// The least reduction, relative to the threshold, that is worth losing the
// prompt cache. It may be out of reach when the rest of the context alone is
// about as large as the threshold.
const MIN_REDUCTION_RATIO = 1 / 10;

export type ElideOptions = {
	// In estimated tokens.
	threshold: number;
	// The keys (`contextPartKey`) of the results elided in the call before this
	// one, which stay elided.
	elidedBefore: ReadonlySet<string>;
	reader: ContextPartReader;
	source: SizeSource;
};

// The keys of the elided parts of a recorded context, all tool results. With
// `messageId`, the message the context's generation wrote, the parts of its
// output are referred to as that message's, as later generations do.
export function elidedPartKeys(
	context: ModelContext,
	messageId?: string,
): Set<string> {
	return new Set(
		context.messages.flatMap(({ parts }) =>
			parts.flatMap(({ ref, treatment }) => {
				if (treatment?.type !== "elided") return [];
				return (
					contextPartKey(
						"output" in ref && messageId !== undefined
							? { message: messageId, part: ref.output }
							: ref,
					) ?? []
				);
			}),
		),
	);
}

function withElided(
	context: ModelContext,
	keys: ReadonlySet<string>,
): ModelContext {
	if (keys.size === 0) return context;
	return {
		...context,
		messages: context.messages.map((message) => ({
			...message,
			parts: message.parts.map((part) =>
				part.treatment === undefined && keys.has(contextPartKey(part.ref) ?? "")
					? {
							ref: part.ref,
							treatment: { type: "elided", placeholder: ELIDED_TOOL_RESULT },
						}
					: part,
			),
		})),
	};
}

function isWrittenByModel(part: ContentPart | undefined): boolean {
	return (
		part?.type === "text" ||
		part?.type === "reasoning" ||
		(part?.type === "tool-call" && part.origin !== "app")
	);
}

type ReadResult = { key: string; size: number };

// The results sent as they are that the model has read, as it wrote something
// after them, from the oldest. `sizes` are those of the messages' parts.
function readToolResults(
	messages: readonly ContextMessage[],
	sizes: readonly (readonly (number | null)[])[],
	reader: ContextPartReader,
): ReadResult[] {
	const results: ReadResult[] = [];
	// Those with nothing of the model after them yet.
	let unread: ReadResult[] = [];
	messages.forEach(({ role, parts }, index) => {
		if (role !== "assistant") return;
		parts.forEach(({ ref, treatment }, i) => {
			const part = resolveContextPart({ ref }, reader);
			if (isWrittenByModel(part)) {
				results.push(...unread);
				unread = [];
				return;
			}
			const key = contextPartKey(ref);
			const size = sizes[index]?.[i];
			if (
				part?.type === "tool-result" &&
				part.providerExecuted !== true &&
				treatment === undefined &&
				key !== undefined &&
				typeof size === "number"
			) {
				unread.push({ key, size });
			}
		});
	});
	return results;
}

// Elides tool results of a context `buildModelContext` made: those elided
// before and, when the context is still larger than the threshold, the oldest
// others the model has read.
export function elideToolResults(
	context: ModelContext,
	{ threshold, elidedBefore, reader, source }: ElideOptions,
): ModelContext {
	const current = withElided(context, elidedBefore);
	const sizes = inputSizes(current, reader, source);
	const total = totalInputSize(sizes);
	if (total <= threshold) return current;
	const placeholderSize = source.count(JSON.stringify(ELIDED_TOOL_RESULT));
	const chosen = new Set<string>();
	let reduction = 0;
	for (const { key, size } of readToolResults(
		current.messages,
		sizes.messages,
		reader,
	)) {
		if (total - reduction <= threshold * TARGET_RATIO) break;
		if (size <= placeholderSize) continue;
		chosen.add(key);
		reduction += size - placeholderSize;
	}
	return reduction < threshold * MIN_REDUCTION_RATIO
		? current
		: withElided(current, chosen);
}
