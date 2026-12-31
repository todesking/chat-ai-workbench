import { type ContentPart, findCitationMarkers } from "@caw/shared";
import type { SourceKind } from "../tools/types.ts";

// The IDs of the sources of tool results are `turn<N><kind><M>`: N is a number
// of the call that is new to the conversation so far, M that of the source in
// the call's result. Imported replies have IDs of the same form.

export function sourceIdOf(
	turn: number,
	kind: SourceKind,
	index: number,
): string {
	return `turn${turn}${kind}${index}`;
}

function sourceIdsIn(part: ContentPart): string[] {
	switch (part.type) {
		case "source":
			return [part.sourceId];
		case "tool-result":
			return (part.sources ?? []).map(({ sourceId }) => sourceId);
		case "text":
			return findCitationMarkers(part.text).flatMap(
				({ sourceIds }) => sourceIds,
			);
		default:
			return [];
	}
}

// Numbers too long to count on from exactly are not taken as one.
const TURN = /^turn(\d{1,15})(?!\d)/;

// The largest N of the parts' source IDs; -1 when there is none.
export function maxSourceTurn(parts: readonly ContentPart[]): number {
	let max = -1;
	for (const part of parts) {
		for (const id of sourceIdsIn(part)) {
			const digits = TURN.exec(id)?.[1];
			if (digits !== undefined) max = Math.max(max, Number(digits));
		}
	}
	return max;
}
