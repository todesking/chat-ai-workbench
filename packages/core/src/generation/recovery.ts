import { eq } from "drizzle-orm";
import type { Db } from "../db/database.ts";
import { generations } from "../db/schema.ts";
import type { GenerationErrorInfo } from "../shared/generation-events.ts";

export const INTERRUPTED_ERROR_CODE = "interrupted";

export type RecoveryResult = { generations: number };

// Run at startup: anything still running was cut off by a previous shutdown.
// Partial content is kept.
export function recoverInterruptedGenerations(
	db: Db,
	now: number = Date.now(),
): RecoveryResult {
	const error: GenerationErrorInfo = {
		code: INTERRUPTED_ERROR_CODE,
		message: "The generation was interrupted by a server shutdown",
	};
	const recovered = db
		.update(generations)
		.set({ status: "error", error, finishedAt: now })
		.where(eq(generations.status, "running"))
		.returning({ id: generations.id })
		.all();
	return { generations: recovered.length };
}
