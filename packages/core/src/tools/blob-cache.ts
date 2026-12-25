import * as z from "zod";
import type { ToolContext } from "./types.ts";

// The part common to the cache values that refer to a response kept as a blob.
export const CachedBlobSchema = z.object({
	rawBlobHash: z.string(),
	fetchedAt: z.iso.datetime(),
});
export type CachedBlob = z.infer<typeof CachedBlobSchema>;

// The cache value under `key` and the bytes of its blob. Undefined when there
// is no value of the schema younger than `maxAge` seconds or its blob is gone.
export function readCachedBlob<T extends CachedBlob>(
	ctx: ToolContext,
	key: string,
	schema: z.ZodType<T>,
	maxAge: number,
): { value: T; bytes: Uint8Array } | undefined {
	const parsed = schema.safeParse(ctx.cache.get(key));
	if (!parsed.success) return undefined;
	const value = parsed.data;
	const age = ctx.now().getTime() - Date.parse(value.fetchedAt);
	if (!(age < maxAge * 1000)) return undefined;
	const blob = ctx.readBlob(value.rawBlobHash);
	return blob === undefined ? undefined : { value, bytes: blob.data };
}
