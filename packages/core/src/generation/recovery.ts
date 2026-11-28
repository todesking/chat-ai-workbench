import { eq } from "drizzle-orm";
import type { Db } from "../db/database.ts";
import { generations, messages } from "../db/schema.ts";
import type { GenerationErrorInfo } from "../shared/generation-events.ts";

export const INTERRUPTED_ERROR_CODE = "interrupted";

export type RecoveryResult = { messages: number; generations: number };

// Run at startup: anything still streaming/running was cut off by a previous
// shutdown. Partial content is kept.
export function recoverInterruptedGenerations(
	db: Db,
	now: number = Date.now(),
): RecoveryResult {
	const error: GenerationErrorInfo = {
		code: INTERRUPTED_ERROR_CODE,
		message: "The generation was interrupted by a server shutdown",
	};
	return db.transaction((tx) => {
		const recoveredMessages = tx
			.update(messages)
			.set({ status: "error" })
			.where(eq(messages.status, "streaming"))
			.returning({ id: messages.id })
			.all();
		const recoveredGenerations = tx
			.update(generations)
			.set({ status: "error", error, finishedAt: now })
			.where(eq(generations.status, "running"))
			.returning({ id: generations.id })
			.all();
		return {
			messages: recoveredMessages.length,
			generations: recoveredGenerations.length,
		};
	});
}
