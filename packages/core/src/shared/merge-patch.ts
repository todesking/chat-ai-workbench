import type { JsonObject, JsonValue } from "./json-value.ts";

// JSON Merge Patch (RFC 7386).

function isObject(value: JsonValue | undefined): value is JsonObject {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function definedEntries(object: JsonObject): [string, JsonValue][] {
	return Object.entries(object).filter(([, value]) => value !== undefined);
}

function cloneJson(value: JsonValue): JsonValue {
	if (Array.isArray(value)) return value.map(cloneJson);
	if (isObject(value)) {
		return Object.fromEntries(
			definedEntries(value).map(([key, item]) => [key, cloneJson(item)]),
		);
	}
	return value;
}

// Object members whose value is undefined are treated as absent.
export function jsonEquals(
	a: JsonValue | undefined,
	b: JsonValue | undefined,
): boolean {
	if (Array.isArray(a)) {
		return (
			Array.isArray(b) &&
			a.length === b.length &&
			a.every((item, index) => jsonEquals(item, b[index]))
		);
	}
	if (isObject(a)) {
		if (!isObject(b)) return false;
		const aEntries = definedEntries(a);
		const bEntries = definedEntries(b);
		return (
			aEntries.length === bEntries.length &&
			aEntries.every(
				([key, value]) =>
					b[key] !== undefined &&
					Object.hasOwn(b, key) &&
					jsonEquals(value, b[key]),
			)
		);
	}
	return a === b;
}

// Returns a new value; neither argument is modified.
export function applyMergePatch(
	target: JsonValue | undefined,
	patch: JsonValue,
): JsonValue {
	if (!isObject(patch)) return cloneJson(patch);
	const result = new Map<string, JsonValue>(
		isObject(target)
			? definedEntries(target).map(([key, value]) => [key, cloneJson(value)])
			: [],
	);
	for (const [key, value] of definedEntries(patch)) {
		if (value === null) result.delete(key);
		else result.set(key, applyMergePatch(result.get(key), value));
	}
	return Object.fromEntries(result);
}

export class MergePatchError extends Error {
	override name = "MergePatchError";
	readonly path: string[];

	constructor(message: string, path: string[]) {
		super(message);
		this.path = path;
	}
}

// A null object member cannot be written by a merge patch (null means
// "remove"); nulls inside arrays are fine because arrays are replaced whole.
function assertWritable(value: JsonValue, path: string[]): void {
	if (value === null) {
		throw new MergePatchError(
			`Cannot express a null value at ${path.join(".")} in a merge patch`,
			path,
		);
	}
	if (isObject(value)) {
		for (const [key, item] of definedEntries(value)) {
			assertWritable(item, [...path, key]);
		}
	}
}

function diff(
	from: JsonValue,
	to: JsonValue,
	path: string[],
	full: boolean,
): JsonValue {
	if (!isObject(from) || !isObject(to)) {
		if (isObject(to)) assertWritable(to, path);
		return cloneJson(to);
	}
	const patch = new Map<string, JsonValue>();
	for (const [key] of definedEntries(from)) {
		if (to[key] === undefined || !Object.hasOwn(to, key)) patch.set(key, null);
	}
	for (const [key, value] of definedEntries(to)) {
		const memberPath = [...path, key];
		const current = Object.hasOwn(from, key) ? from[key] : undefined;
		if (
			current !== undefined &&
			jsonEquals(current, value) &&
			(!full || value === null)
		) {
			continue;
		}
		if (current === undefined) {
			assertWritable(value, memberPath);
			patch.set(key, cloneJson(value));
		} else {
			if (value === null) assertWritable(value, memberPath);
			patch.set(key, diff(current, value, memberPath, full));
		}
	}
	return Object.fromEntries(patch);
}

export type CreateMergePatchOptions = {
	// Also write members that are unchanged, so the patch carries all of `to`.
	includeUnchanged?: boolean;
};

// Builds a patch such that applyMergePatch(from, patch) equals `to`. Arrays
// are replaced whole. Throws MergePatchError when `to` needs a null object
// member that `from` does not already have, which RFC 7386 cannot express.
export function createMergePatch(
	from: JsonValue,
	to: JsonValue,
	options: CreateMergePatchOptions = {},
): JsonValue {
	return diff(from, to, [], options.includeUnchanged ?? false);
}
