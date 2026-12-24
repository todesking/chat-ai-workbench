// Maps the ends of a selection in rendered Markdown to offsets in its source.

// Where one end of a selection lies, with the source range of the rendered
// element it is in.
export type SourcePoint =
	// In the text of a text node: `length` is the rendered length and `offset`
	// the position in it.
	| { kind: "text"; start: number; end: number; length: number; offset: number }
	// In an element that cannot be split (math, inline code, images).
	| { kind: "atomic"; start: number; end: number }
	// In the code of a code block: `bodyStart` is the source offset of the code
	// and `offset` the position in it.
	| {
			kind: "code";
			start: number;
			end: number;
			bodyStart: number;
			offset: number;
	  };

type Side = "start" | "end";

function textOffset(
	point: Extract<SourcePoint, { kind: "text" }>,
	side: Side,
): number {
	const offset = Math.min(Math.max(point.offset, 0), point.length);
	if (offset === 0) return point.start;
	if (offset === point.length) return point.end;
	// Escapes and character references render shorter than their source, so
	// positions inside such a node cannot be mapped: take the whole node.
	if (point.length !== point.end - point.start) {
		return side === "start" ? point.start : point.end;
	}
	return point.start + offset;
}

function snap(point: SourcePoint, side: Side): number {
	return side === "start" ? point.start : point.end;
}

// The source range of a selection from `start` to `end`. Within one code block
// only the selected part of the code is taken; a selection reaching out of a
// code block takes it whole with its fences.
export function sourceRange(
	start: SourcePoint,
	end: SourcePoint,
): { start: number; end: number } {
	if (
		start.kind === "code" &&
		end.kind === "code" &&
		start.start === end.start
	) {
		return {
			start: start.bodyStart + start.offset,
			end: end.bodyStart + end.offset,
		};
	}
	const offsetOf = (point: SourcePoint, side: Side) =>
		point.kind === "text" ? textOffset(point, side) : snap(point, side);
	return { start: offsetOf(start, "start"), end: offsetOf(end, "end") };
}

// The quote for a selection: the source in its range without surrounding
// whitespace ("" when nothing is left).
export function sourceQuote(
	source: string,
	start: SourcePoint,
	end: SourcePoint,
): string {
	const range = sourceRange(start, end);
	if (range.end <= range.start) return "";
	return source.slice(range.start, range.end).trim();
}
