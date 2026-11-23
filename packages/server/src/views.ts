import {
	type Conversation,
	type Db,
	type Generation,
	getGenerations,
	getMessageByGenerationId,
	type Message,
	parseGenerationError,
} from "@caw/core";
import type { z } from "@hono/zod-openapi";
import type {
	ConversationSchema,
	ConversationSummarySchema,
	GenerationSchema,
	MessageGenerationSchema,
	MessageSchema,
} from "./schemas.ts";

export type ConversationView = z.infer<typeof ConversationSchema>;
export type ConversationSummaryView = z.infer<typeof ConversationSummarySchema>;
export type MessageView = z.infer<typeof MessageSchema>;
export type MessageGenerationView = z.infer<typeof MessageGenerationSchema>;
export type GenerationView = z.infer<typeof GenerationSchema>;

export function conversationSummaryView(
	row: Conversation,
): ConversationSummaryView {
	return {
		id: row.id,
		title: row.title,
		createdAt: row.createdAt,
		updatedAt: row.updatedAt,
		deletedAt: row.deletedAt,
	};
}

export function conversationView(row: Conversation): ConversationView {
	return {
		...conversationSummaryView(row),
		activeLeafId: row.activeLeafId,
		defaultSettings: row.defaultSettings,
	};
}

// Attaches the generation summary to assistant messages.
export function messageViews(db: Db, rows: Message[]): MessageView[] {
	const ids = rows.flatMap((m) => (m.generationId ? [m.generationId] : []));
	const summaries = new Map<string, MessageGenerationView>();
	for (const g of getGenerations(db, ids)) {
		summaries.set(g.id, {
			id: g.id,
			provider: g.provider,
			model: g.modelId,
			status: g.status,
			usage: g.usage,
			finishReason: g.finishReason,
			error: parseGenerationError(g.error),
		});
	}
	return rows.map((m) => ({
		id: m.id,
		conversationId: m.conversationId,
		parentId: m.parentId,
		role: m.role,
		content: m.content,
		status: m.status,
		generationId: m.generationId,
		createdAt: m.createdAt,
		generation:
			m.generationId === null ? null : (summaries.get(m.generationId) ?? null),
	}));
}

export function generationView(db: Db, row: Generation): GenerationView {
	const message = getMessageByGenerationId(db, row.id);
	return {
		id: row.id,
		conversationId: row.conversationId,
		purpose: row.purpose,
		presetId: row.presetId,
		provider: row.provider,
		model: row.modelId,
		settings: row.settings,
		providerSnapshot: row.providerSnapshot,
		inputMessageIds: row.inputMessageIds,
		status: row.status,
		usage: row.usage,
		finishReason: row.finishReason,
		error: parseGenerationError(row.error),
		attempts: row.attempts,
		startedAt: row.startedAt,
		finishedAt: row.finishedAt,
		messageId: message?.id ?? null,
	};
}
