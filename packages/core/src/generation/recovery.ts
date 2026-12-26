import type { GenerationErrorInfo } from "@caw/shared";
import type { Db } from "../db/database.ts";
import { failRunningGenerations } from "../db/generations.ts";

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
	return { generations: failRunningGenerations(db, error, now) };
}
