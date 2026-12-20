import { CITE_FAMILY, findCitationMarkers } from "@caw/core/shared";
import type {
	Data,
	Parent,
	PhrasingContent,
	Root,
	RootContent,
	Text,
} from "mdast";

// A `cite` marker, rendered as a `cite` element (see `CitationChip`) holding
// nothing, with the marker's source ids and locator as properties.
export type Citation = {
	type: "citation";
	sourceIds: string[];
	locator: string | null;
	data?: Data;
	position?: Text["position"];
};

declare module "mdast" {
	interface PhrasingContentMap {
		citation: Citation;
	}
	interface RootContentMap {
		citation: Citation;
	}
}

export const CITATION_TAG = "cite";

// On the rendered chips, whose text is not the message's (see the table of
// contents).
export const CITATION_ATTRIBUTE = "data-citation";

type Position = NonNullable<Text["position"]>;
type Point = Position["start"];

// Points of a source at increasing offsets, from a known point.
function pointer(source: string, base: Point) {
	let point = base;
	return (offset: number): Point => {
		let { line, column } = point;
		for (let index = point.offset ?? offset; index < offset; index++) {
			if (source[index] === "\n") {
				line++;
				column = 1;
			} else {
				column++;
			}
		}
		point = { line, column, offset };
		return point;
	};
}

function citationNode(
	sourceIds: string[],
	locator: string | null,
	position: Position | undefined,
): Citation {
	return {
		type: "citation",
		sourceIds,
		locator,
		data: {
			hName: CITATION_TAG,
			hProperties: {
				dataSourceIds: sourceIds.join(" "),
				...(locator === null ? {} : { dataLocator: locator }),
			},
			hChildren: [],
		},
		...(position === undefined ? {} : { position }),
	};
}

// The source offsets of the markers of a text node, when each is found in
// the node's source as written (the text around them may differ from its
// source: escapes, character references).
function markerOffsets(
	node: Text,
	markers: readonly { start: number; end: number }[],
	source: string,
): { start: number; end: number }[] | undefined {
	const start = node.position?.start.offset;
	const end = node.position?.end.offset;
	if (start === undefined || end === undefined) return undefined;
	const offsets: { start: number; end: number }[] = [];
	let from = start;
	for (const marker of markers) {
		const raw = node.value.slice(marker.start, marker.end);
		const found = source.indexOf(raw, from);
		if (found === -1 || found + raw.length > end) return undefined;
		offsets.push({ start: found, end: found + raw.length });
		from = found + raw.length;
	}
	return offsets;
}

// Splits a text node at its markers: `cite` markers become citation nodes
// and those of other families are dropped. The pieces keep their range of
// the source when the markers are found there.
function splitText(node: Text, source: string): PhrasingContent[] {
	const markers = findCitationMarkers(node.value);
	if (markers.length === 0) return [node];
	const offsets = markerOffsets(node, markers, source);
	const nodeStart = node.position?.start;
	const nodeEnd = node.position?.end.offset;
	const pointAt =
		offsets === undefined || nodeStart === undefined
			? undefined
			: pointer(source, nodeStart);
	const rangeOf = (from: number | undefined, to: number | undefined) =>
		pointAt === undefined || from === undefined || to === undefined
			? undefined
			: { start: pointAt(from), end: pointAt(to) };
	const result: PhrasingContent[] = [];
	const pushText = (value: string, position: Position | undefined) => {
		if (value === "") return;
		result.push({
			type: "text",
			value,
			...(position === undefined ? {} : { position }),
		});
	};
	let textStart = 0;
	let sourceStart = nodeStart?.offset;
	markers.forEach((marker, index) => {
		const at = offsets?.[index];
		pushText(
			node.value.slice(textStart, marker.start),
			rangeOf(sourceStart, at?.start),
		);
		const position = rangeOf(at?.start, at?.end);
		if (marker.family === CITE_FAMILY) {
			result.push(citationNode(marker.sourceIds, marker.locator, position));
		}
		textStart = marker.end;
		sourceStart = at?.end;
	});
	pushText(node.value.slice(textStart), rangeOf(sourceStart, nodeEnd));
	return result;
}

function transform(parent: Root | Parent, source: string): void {
	parent.children = parent.children.flatMap((child): RootContent[] => {
		if (child.type === "text") return splitText(child, source);
		if ("children" in child) transform(child, source);
		return [child];
	});
}

// Turns the `cite` markers of the text into citation nodes and drops the
// markers of other families. Markers in code are left alone, as code is not
// text.
export function remarkCitations() {
	return (tree: Root, file: { value: unknown }) => {
		transform(tree, typeof file.value === "string" ? file.value : "");
	};
}
