import {
	CITE_FAMILY,
	findCitationMarkers,
	type SourcePart,
	type ToolResultSource,
} from "@caw/shared";
import type { ContentPart } from "../../api/types.ts";

export type SourceMap = ReadonlyMap<string, SourcePart>;

// The sources of a message by `sourceId`.
export function messageSources(content: readonly ContentPart[]): SourceMap {
	const sources = new Map<string, SourcePart>();
	for (const part of content) {
		if (part.type === "source" && !sources.has(part.sourceId)) {
			sources.set(part.sourceId, part);
		}
	}
	return sources;
}

// The sources of a tool result by `sourceId`.
export function toolResultSources(
	sources: readonly ToolResultSource[],
): SourceMap {
	return new Map(
		sources.map((source) => [source.sourceId, { type: "source", ...source }]),
	);
}

export function hostnameOf(url: string): string | undefined {
	try {
		const { hostname } = new URL(url);
		return hostname === "" ? undefined : hostname.replace(/^www\./, "");
	} catch {
		return undefined;
	}
}

// What a citation shows of a source: the site's name, else the URL's host,
// else the title.
export function sourceName(source: SourcePart): string {
	return (
		source.attribution ??
		(source.url === undefined ? undefined : hostnameOf(source.url)) ??
		source.title ??
		source.sourceId
	);
}

export function formatPublishedAt(ms: number): string {
	return new Date(ms).toLocaleDateString(undefined, {
		year: "numeric",
		month: "short",
		day: "numeric",
	});
}

export type ResolvedCitation = {
	found: SourcePart[];
	// The ids without a source in the message.
	missing: string[];
	// "Name", or "Name +2" for several sources; the ids when none is found.
	label: string;
};

export function resolveCitation(
	sourceIds: readonly string[],
	sources: SourceMap,
): ResolvedCitation {
	const ids = [...new Set(sourceIds)];
	const found: SourcePart[] = [];
	const missing: string[] = [];
	for (const id of ids) {
		const source = sources.get(id);
		if (source === undefined) missing.push(id);
		else found.push(source);
	}
	const first = found[0];
	const name = first === undefined ? (missing[0] ?? "") : sourceName(first);
	const others = ids.length - 1;
	return {
		found,
		missing,
		label: others > 0 ? `${name} +${others}` : name,
	};
}

function escapeLinkText(text: string): string {
	return text.replace(/[\\[\]]/g, (c) => `\\${c}`);
}

function escapeLinkUrl(url: string): string {
	return url.replace(
		/[\s()<>]/g,
		(c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`,
	);
}

// The text with each `cite` marker replaced by Markdown links to its sources
// (" ([Name](url))"); sources without a URL, unknown ids and the markers of
// other families are left out.
export function textWithCitationLinks(
	text: string,
	sources: SourceMap,
): string {
	let result = "";
	let position = 0;
	for (const marker of findCitationMarkers(text)) {
		result += text.slice(position, marker.start);
		position = marker.end;
		if (marker.family !== CITE_FAMILY) continue;
		const links = resolveCitation(marker.sourceIds, sources).found.flatMap(
			(source) =>
				source.url === undefined
					? []
					: [
							`[${escapeLinkText(sourceName(source))}](${escapeLinkUrl(source.url)})`,
						],
		);
		if (links.length === 0) continue;
		const space = result === "" || /\s$/.test(result) ? "" : " ";
		result += `${space}(${links.join(", ")})`;
	}
	return result + text.slice(position);
}
