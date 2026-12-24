import {
	type ConversationWithStatus,
	type Db,
	findAncestorGeneration,
	findPreviousVersionGenerationId,
	type Generation,
	type GenerationListItem,
	getGeneration,
	getLlmCalls,
	getMessageByGenerationId,
	getMessageGenerations,
	getToolRuns,
	type LlmCall,
	type Message,
	providerDeclaration,
	type StoredToolRun,
	stepTotals,
} from "@caw/core";
import {
	type AppSettingsSchema,
	type Config,
	type ConversationSchema,
	type ConversationSummarySchema,
	type GenerationSchema,
	type GenerationSummarySchema,
	type MessageContent,
	type MessageGenerationSchema,
	type MessageSchema,
	OUTPUT_PREVIEW_LENGTH,
	type ProviderConfig,
	type ProviderSchema,
	submitKey,
} from "@caw/shared";
import type { z } from "@hono/zod-openapi";
import { notFound } from "./errors.ts";
import type { ProvidersApi } from "./router.ts";

export type ConversationView = z.infer<typeof ConversationSchema>;
export type ConversationSummaryView = z.infer<typeof ConversationSummarySchema>;
export type MessageView = z.infer<typeof MessageSchema>;
export type MessageGenerationView = z.infer<typeof MessageGenerationSchema>;
export type GenerationView = z.infer<typeof GenerationSchema>;
export type GenerationSummaryView = z.infer<typeof GenerationSummarySchema>;
export type ProviderView = z.infer<typeof ProviderSchema>;
export type AppSettingsView = z.infer<typeof AppSettingsSchema>;

export function conversationSummaryView(
	row: ConversationWithStatus,
): ConversationSummaryView {
	return {
		id: row.id,
		title: row.title,
		createdAt: row.createdAt,
		updatedAt: row.updatedAt,
		deletedAt: row.deletedAt,
		projectId: row.projectId,
		source:
			row.sourceService === null || row.sourceId === null
				? null
				: {
						service: row.sourceService,
						id: row.sourceId,
						updatedAt: row.sourceUpdatedAt,
					},
		running: row.running,
		unseenResult: row.unseenResult,
	};
}

export function conversationView(
	row: ConversationWithStatus,
): ConversationView {
	return {
		...conversationSummaryView(row),
		activeLeafId: row.activeLeafId,
		defaultSettings: row.defaultSettings,
	};
}

// Attaches the summary of the generation that writes each message.
export function messageViews(db: Db, rows: Message[]): MessageView[] {
	const ids = rows.flatMap((m) => (m.generationId ? [m.generationId] : []));
	const summaries = new Map<string, MessageGenerationView>();
	for (const g of getMessageGenerations(db, ids)) {
		summaries.set(g.id, {
			id: g.id,
			provider: g.provider,
			model: g.model,
			status: g.status,
			usage: g.usage,
			finishReason: g.finishReason,
			error: g.error,
		});
	}
	return rows.map((m) => ({
		id: m.id,
		conversationId: m.conversationId,
		parentId: m.parentId,
		role: m.role,
		content: m.content,
		createdAt: m.createdAt,
		aside: m.aside,
		importedModel: m.importedModel,
		generation:
			m.generationId === null ? null : (summaries.get(m.generationId) ?? null),
	}));
}

// The context is served on its own.
function llmCallView(call: LlmCall): GenerationView["llmCalls"][number] {
	return {
		call: call.call,
		startedAt: call.startedAt,
		finishedAt: call.finishedAt ?? null,
		attempts: call.attempts,
		usage: call.usage ?? null,
		...(call.providerUsage === undefined
			? {}
			: { providerUsage: call.providerUsage }),
		finishReason: call.finishReason ?? null,
		outputStart: call.outputStart,
		outputEnd: call.outputEnd ?? null,
	};
}

function toolRunView(run: StoredToolRun): GenerationView["toolRuns"][number] {
	return {
		call: run.call,
		toolCallId: run.toolCallId,
		toolName: run.toolName,
		callPart: run.callPart,
		resultPart: run.resultPart ?? null,
		startedAt: run.startedAt,
		finishedAt: run.finishedAt ?? null,
		isError: run.isError ?? null,
	};
}

export function generationView(db: Db, row: Generation): GenerationView {
	const calls = getLlmCalls(db, row.id);
	const message = getMessageByGenerationId(db, row.id);
	const previous =
		row.purpose === "reply" && message?.parentId != null
			? findAncestorGeneration(db, message.parentId)
			: undefined;
	const previousVersion =
		row.purpose === "reply" && message !== undefined
			? findPreviousVersionGenerationId(db, message)
			: undefined;
	return {
		id: row.id,
		conversationId: row.conversationId,
		purpose: row.purpose,
		presetId: row.presetId,
		provider: row.provider,
		model: row.model,
		settings: row.settings,
		providerSnapshot: row.providerSnapshot,
		inputMessageIds: row.inputMessageIds,
		status: row.status,
		...stepTotals(calls),
		error: row.error,
		startedAt: row.startedAt,
		finishedAt: row.finishedAt,
		messageId: message?.id ?? null,
		previousGenerationId: previous?.generation.id ?? null,
		previousVersionGenerationId: previousVersion ?? null,
		output: row.output,
		toolOptions: row.toolOptions,
		projectContext: row.projectContext,
		llmCalls: calls.map(llmCallView),
		toolRuns: getToolRuns(db, row.id).map(toolRunView),
	};
}

export function storedGenerationView(db: Db, id: string): GenerationView {
	const row = getGeneration(db, id);
	if (row === undefined) throw notFound(`generation ${id} not found`);
	return generationView(db, row);
}

export function outputPreview(output: MessageContent | null): string | null {
	if (output === null) return null;
	const text = output
		.flatMap((part) => (part.type === "text" ? [part.text] : []))
		.join("")
		.replace(/\s+/g, " ")
		.trim();
	if (text === "") return null;
	// Cut by code points so that surrogate pairs stay intact.
	const chars = Array.from(text);
	return chars.length > OUTPUT_PREVIEW_LENGTH
		? `${chars.slice(0, OUTPUT_PREVIEW_LENGTH).join("")}…`
		: text;
}

export function generationSummaryView(
	row: GenerationListItem,
): GenerationSummaryView {
	return {
		id: row.id,
		conversationId: row.conversationId,
		conversationTitle: row.conversationTitle,
		conversationDeleted: row.conversationDeleted,
		purpose: row.purpose,
		presetId: row.presetId,
		provider: row.provider,
		model: row.model,
		status: row.status,
		usage: row.usage,
		finishReason: row.finishReason,
		error: row.error,
		attemptCount: row.attemptCount,
		startedAt: row.startedAt,
		finishedAt: row.finishedAt,
		messageId: row.messageId,
		outputPreview: outputPreview(row.output),
	};
}

// Secret values are never included; only whether one is set.
export function providerView(
	providers: Pick<ProvidersApi, "hasSecret">,
	id: string,
	provider: ProviderConfig,
): ProviderView {
	const { name, apiKey, ...rest } = provider;
	const view = {
		id,
		name: name ?? null,
		...rest,
		...providerDeclaration(provider.type),
	};
	if (apiKey === undefined) return view;
	return {
		...view,
		apiKey:
			"secret" in apiKey
				? {
						secret: apiKey.secret,
						hasSecret: providers.hasSecret(apiKey.secret),
					}
				: apiKey,
	};
}

export function appSettingsView(config: Config): AppSettingsView {
	return {
		defaultPresetId: config.defaultPresetId ?? null,
		titleGeneration: config.titleGeneration ?? null,
		ui: { submitKey: submitKey(config) },
	};
}
