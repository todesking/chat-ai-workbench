import { withReadableMarkers } from "./readable-markers.ts";
import { isHttpUrl } from "./tool-parts.ts";

// How a JSON value is shown, decided by its form alone.
export type OutputShape =
	| { kind: "text"; text: string }
	| { kind: "url"; url: string }
	// A value that is nothing, or no text, in its JSON notation.
	| { kind: "literal"; text: string }
	| { kind: "fields"; fields: { name: string; value: OutputShape }[] }
	// Null: the row's object does not have the column's member.
	| { kind: "rows"; columns: string[]; rows: (OutputShape | null)[][] }
	| { kind: "list"; items: OutputShape[] }
	| { kind: "json"; text: string };

// Tables and lists nested deeper are shown as JSON.
const MAX_LEVELS = 3;

function isContainer(value: unknown): value is object {
	return typeof value === "object" && value !== null;
}

// `value` is JSON.
export function outputShape(value: unknown, level = 1): OutputShape {
	if (typeof value === "string") return stringShape(value);
	if (typeof value === "number") return { kind: "text", text: String(value) };
	if (!isContainer(value) || Object.keys(value).length === 0) {
		return { kind: "literal", text: JSON.stringify(value) };
	}
	const shape =
		level > MAX_LEVELS
			? null
			: Array.isArray(value)
				? arrayShape(value, level)
				: fieldsShape(value, level);
	return shape ?? { kind: "json", text: JSON.stringify(value, null, 2) };
}

function stringShape(value: string): OutputShape {
	if (value.trim() === "") {
		return { kind: "literal", text: JSON.stringify(value) };
	}
	// A text may start with a URL.
	return isHttpUrl(value) && !/\s/.test(value)
		? { kind: "url", url: value }
		: { kind: "text", text: withReadableMarkers(value) };
}

function fieldsShape(value: object, level: number): OutputShape {
	return {
		kind: "fields",
		fields: Object.entries(value).map(([name, member]) => ({
			name,
			value: outputShape(member, level + 1),
		})),
	};
}

// Null for an array whose items are not all alike.
function arrayShape(items: unknown[], level: number): OutputShape | null {
	if (!items.some(isContainer)) {
		return { kind: "list", items: items.map((item) => outputShape(item)) };
	}
	const objects: Map<string, unknown>[] = [];
	for (const item of items) {
		if (!isContainer(item) || Array.isArray(item)) return null;
		objects.push(new Map(Object.entries(item)));
	}
	const columns = [...new Set(objects.flatMap((object) => [...object.keys()]))];
	if (columns.length === 0) return null;
	return {
		kind: "rows",
		columns,
		rows: objects.map((object) =>
			columns.map((column) => {
				const member = object.get(column);
				return member === undefined ? null : outputShape(member, level + 1);
			}),
		),
	};
}
