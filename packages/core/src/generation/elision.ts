import type { ModelContext } from "@caw/shared";
import { elidedPartKeys, elideToolResults } from "../context/elide.ts";
import type { ContextPartReader } from "../context/render.ts";
import { loadTokenCounter } from "../context/token-counter.ts";
import { type SizeSource, storedBlobText } from "../context/tokens.ts";
import type { Db } from "../db/database.ts";
import { getLastLlmCallContext } from "../db/generation-records.ts";

export type ElisionInput = {
	threshold: number;
	// The input messages, in order.
	messages: readonly { id: string; generationId: string | null }[];
	reader: ContextPartReader;
};

// The results elided when the last of the messages was written that a
// generation with an LLM call wrote.
function elidedInHistory(
	db: Db,
	messages: ElisionInput["messages"],
): Set<string> {
	for (const { id, generationId } of messages.toReversed()) {
		if (generationId === null) continue;
		const context = getLastLlmCallContext(db, generationId);
		if (context !== undefined) return elidedPartKeys(context, id);
	}
	return new Set();
}

// Returns what elides old tool results from the contexts of a generation's LLM
// calls, given one after another.
export async function startElision(
	db: Db,
	{ threshold, messages, reader }: ElisionInput,
): Promise<(context: ModelContext) => ModelContext> {
	const source: SizeSource = {
		count: await loadTokenCounter(),
		blobText: (hash) => storedBlobText(db, hash),
		known: new Map(),
	};
	let elidedBefore = elidedInHistory(db, messages);
	return (context) => {
		const elided = elideToolResults(context, {
			threshold,
			elidedBefore,
			reader,
			source,
		});
		elidedBefore = elidedPartKeys(elided);
		return elided;
	};
}
