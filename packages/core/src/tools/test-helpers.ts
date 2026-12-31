import { createHash } from "node:crypto";
import type { JsonValue } from "@caw/shared";
import type { ToolExecutionContext, ToolFetch } from "./types.ts";

export type StoredTestBlob = { data: Uint8Array; mediaType: string };

export type TestToolContext = ToolExecutionContext & {
	blobs: Map<string, StoredTestBlob>;
	blobText(hash: string): string;
	// Cache values by tool name, then key.
	caches: Map<string, Map<string, JsonValue>>;
	// Tool names passed to the default invalidateApiKey.
	invalidatedApiKeys: string[];
};

const unexpectedFetch: ToolFetch = async (url) => {
	throw new Error(`Unexpected fetch: ${url}`);
};

export function testToolContext(
	overrides: Partial<ToolExecutionContext> = {},
): TestToolContext {
	const blobs = new Map<string, StoredTestBlob>();
	const caches = new Map<string, Map<string, JsonValue>>();
	const invalidatedApiKeys: string[] = [];
	return {
		signal: new AbortController().signal,
		sourceId: (kind, index) => `turn0${kind}${index}`,
		saveBlob(data, mediaType) {
			const hash = createHash("sha256").update(data).digest("hex");
			if (!blobs.has(hash)) blobs.set(hash, { data, mediaType });
			return hash;
		},
		readBlob: (hash) => blobs.get(hash),
		fetch: unexpectedFetch,
		now: () => new Date("2026-01-02T03:04:05.000Z"),
		cache: {
			get: (tool, key) => structuredClone(caches.get(tool)?.get(key)),
			set(tool, key, value) {
				let entries = caches.get(tool);
				if (entries === undefined) {
					entries = new Map();
					caches.set(tool, entries);
				}
				entries.set(key, structuredClone(value));
			},
		},
		apiKey: async () => undefined,
		invalidateApiKey: (tool) => {
			invalidatedApiKeys.push(tool);
		},
		...overrides,
		blobs,
		blobText(hash) {
			const blob = blobs.get(hash);
			if (blob === undefined) throw new Error(`No blob: ${hash}`);
			return new TextDecoder().decode(blob.data);
		},
		caches,
		invalidatedApiKeys,
	};
}
