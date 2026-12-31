import type {
	ContentPart,
	ModelContext,
	ModelContextPart,
} from "../../api/types.ts";

export type SystemSource = ModelContext["system"][number]["source"];

export const SYSTEM_SOURCE_LABELS: Record<SystemSource, string> = {
	settings: "Settings",
	project_name: "Project name",
	project_instructions: "Project instructions",
	project_documents: "Project documents",
	citations: "Citations",
	app: "App",
};

export function isPartSent({
	treatment,
}: Pick<ModelContextPart, "treatment">): boolean {
	return treatment?.type !== "omitted" && treatment?.type !== "compacted";
}

// A run of a context message's parts that are shown the same way. `index` is
// the position of its first part in the message.
export type ContextSegment =
	| {
			kind: "sent" | "inline" | "omitted" | "compacted";
			parts: ContentPart[];
			index: number;
	  }
	| { kind: "elided"; part: ContentPart; placeholder: string; index: number }
	| { kind: "missing"; count: number; index: number };

// Consecutive parts of the same kind are grouped, but for elided parts, which
// each show what was sent in their place. A part that is not found counts as
// missing whatever its treatment.
export function contextSegments(
	parts: readonly ModelContextPart[],
): ContextSegment[] {
	const segments: ContextSegment[] = [];
	parts.forEach(({ ref, treatment, part }, index) => {
		const last = segments.at(-1);
		if (part === null) {
			if (last?.kind === "missing") last.count += 1;
			else segments.push({ kind: "missing", count: 1, index });
			return;
		}
		if (treatment?.type === "elided") {
			segments.push({
				kind: "elided",
				part,
				placeholder: treatment.placeholder,
				index,
			});
			return;
		}
		const kind =
			treatment !== undefined
				? treatment.type
				: "inline" in ref
					? "inline"
					: "sent";
		if (last !== undefined && last.kind === kind) last.parts.push(part);
		else segments.push({ kind, parts: [part], index });
	});
	return segments;
}

// The parts of a message as the model got them, where tool calls find their
// results: an elided tool result was sent with the placeholder as its output.
export function sentResults(parts: readonly ModelContextPart[]): ContentPart[] {
	return parts.flatMap(({ part, treatment }): ContentPart[] => {
		if (part === null) return [];
		if (treatment?.type === "elided" && part.type === "tool-result") {
			const { body: _body, raw: _raw, ...rest } = part;
			return [{ ...rest, output: treatment.placeholder }];
		}
		return [part];
	});
}

export function missingPartCount(context: ModelContext): number {
	return context.messages.reduce(
		(count, message) =>
			count + message.parts.filter((part) => part.part === null).length,
		0,
	);
}

const PART_TYPE_LABELS: Record<ContentPart["type"], string> = {
	text: "text",
	reasoning: "reasoning",
	file: "file",
	source: "source",
	compaction: "compaction",
	"tool-call": "tool call",
	"tool-result": "tool result",
};

// The kinds of parts in a run, in order of first appearance.
export function partTypesLabel(parts: readonly ContentPart[]): string {
	return [...new Set(parts.map((part) => PART_TYPE_LABELS[part.type]))].join(
		", ",
	);
}
