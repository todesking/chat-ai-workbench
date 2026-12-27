// Helpers for the API schemas of this directory; not exported from it.
import * as z from "zod";

// For schemas named with `.meta({ id })`: the OpenAPI generator builds a
// component from its first use, so `.nullable()` there would make the
// component itself nullable.
export function orNull<S extends z.ZodType>(schema: S) {
	return z.union([schema, z.null()]);
}

// The range a `Date` can hold.
const MAX_TIMESTAMP = 8.64e15;

export const TimestampSchema = z
	.number()
	.int()
	.min(-MAX_TIMESTAMP)
	.max(MAX_TIMESTAMP)
	.meta({ description: "Unix time (ms)" });
