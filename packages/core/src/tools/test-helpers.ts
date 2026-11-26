import { createHash } from "node:crypto";
import type { ToolContext, ToolFetch } from "./types.ts";

export type StoredTestBlob = { data: Uint8Array; mediaType: string };

export type TestToolContext = ToolContext & {
	blobs: Map<string, StoredTestBlob>;
	blobText(hash: string): string;
};

const unexpectedFetch: ToolFetch = async (url) => {
	throw new Error(`Unexpected fetch: ${url}`);
};

export function testToolContext(
	overrides: Partial<ToolContext> = {},
): TestToolContext {
	const blobs = new Map<string, StoredTestBlob>();
	return {
		signal: new AbortController().signal,
		saveBlob(data, mediaType) {
			const hash = createHash("sha256").update(data).digest("hex");
			blobs.set(hash, { data, mediaType });
			return hash;
		},
		fetch: unexpectedFetch,
		now: () => new Date("2026-01-02T03:04:05.000Z"),
		...overrides,
		blobs,
		blobText(hash) {
			const blob = blobs.get(hash);
			if (blob === undefined) throw new Error(`No blob: ${hash}`);
			return new TextDecoder().decode(blob.data);
		},
	};
}
