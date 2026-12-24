import { and, eq } from "drizzle-orm";
import { checkProject } from "./db/conversations.ts";
import type { Db } from "./db/database.ts";
import { type Conversation, conversations, messages } from "./db/schema.ts";
import { GenerationRequestError } from "./generation/errors.ts";
import {
	checkBlobReferences,
	checkSourceParts,
	validateAside,
} from "./generation/message-checks.ts";
import {
	type ImportConversationBody,
	ImportConversationBodySchema,
	type ImportMessage,
	type MessageAside,
	type MessageRole,
} from "./shared/conversation.ts";
import { uuidv7 } from "./uuid.ts";

export type ImportErrorCode = "already_imported";

export class ImportError extends Error {
	override name = "ImportError";
	readonly code: ImportErrorCode;
	// The conversation imported from the same source before.
	readonly conversationId: string;

	constructor(code: ImportErrorCode, message: string, conversationId: string) {
		super(message);
		this.code = code;
		this.conversationId = conversationId;
	}
}

export type ImportedConversation = {
	conversation: Conversation;
	// The created message's ID for each key of the input.
	messageIds: Record<string, string>;
};

export function findImportedConversation(
	db: Db,
	source: { service: string; id: string },
): string | undefined {
	return db
		.select({ id: conversations.id })
		.from(conversations)
		.where(
			and(
				eq(conversations.sourceService, source.service),
				eq(conversations.sourceId, source.id),
			),
		)
		.get()?.id;
}

// Creates a conversation with its whole message tree in one transaction,
// with the given times and no generations, nor title generation. Throws a
// ZodError for an invalid input or tree, ImportError already_imported when a
// conversation (in the trash or not) has the same source, RepositoryError
// invalid_reference for a project that does not exist or is in the trash or
// a missing blob, and GenerationRequestError invalid_aside / invalid_sources
// for a message breaking those rules.
export function importConversation(
	db: Db,
	body: ImportConversationBody,
	now: number = Date.now(),
): ImportedConversation {
	const input = ImportConversationBodySchema.parse(body);
	return db.transaction(() => {
		const existing = findImportedConversation(db, input.source);
		if (existing !== undefined) {
			throw new ImportError(
				"already_imported",
				`${input.source.service} conversation ${input.source.id} was already imported as ${existing}`,
				existing,
			);
		}
		if (input.projectId != null) checkProject(db, input.projectId);

		const nodes = new Map<string, TreeNode>();
		for (const message of input.messages) {
			const parent =
				message.parentKey === null ? undefined : nodes.get(message.parentKey);
			checkBlobReferences(db, message.content);
			checkSourceParts(message);
			const aside = validateAside(message, message.parentKey, parent?.role);
			nodes.set(message.key, {
				role: message.role,
				aside,
				inAside: aside !== null || parent?.inAside === true,
			});
		}
		const activeLeafKey = findActiveLeafKey(input, nodes);
		const ids = messageIds(input.messages);

		const created = db
			.insert(conversations)
			.values({
				id: uuidv7(input.createdAt),
				title: input.title,
				createdAt: input.createdAt,
				updatedAt: input.updatedAt,
				seenAt: now,
				projectId: input.projectId ?? null,
				sourceService: input.source.service,
				sourceId: input.source.id,
				sourceUpdatedAt: input.source.updatedAt,
			})
			.returning()
			.get();
		const idOf = (key: string): string => {
			const id = ids.get(key);
			if (id === undefined) throw new Error(`no id for message ${key}`);
			return id;
		};
		for (const message of input.messages) {
			db.insert(messages)
				.values({
					id: idOf(message.key),
					conversationId: created.id,
					parentId: message.parentKey === null ? null : idOf(message.parentKey),
					role: message.role,
					content: message.content,
					createdAt: message.createdAt,
					aside: nodes.get(message.key)?.aside ?? null,
					importedModel: message.model ?? null,
				})
				.run();
		}
		const conversation =
			activeLeafKey === undefined
				? created
				: db
						.update(conversations)
						.set({ activeLeafId: idOf(activeLeafKey) })
						.where(eq(conversations.id, created.id))
						.returning()
						.get();
		return { conversation, messageIds: Object.fromEntries(ids) };
	});
}

type TreeNode = {
	role: MessageRole;
	aside: MessageAside | null;
	// The message is the root of an aside or below one.
	inAside: boolean;
};

// IDs made in the order of creation time (input order among equal ones), so
// that they break ties between siblings in the input's order.
function messageIds(list: ImportMessage[]): Map<string, string> {
	const order = list
		.map((message, index) => ({ message, index }))
		.sort(
			(a, b) => a.message.createdAt - b.message.createdAt || a.index - b.index,
		);
	const ids = new Map<string, string>();
	for (const { message } of order) {
		ids.set(message.key, uuidv7(message.createdAt));
	}
	return ids;
}

// The given active leaf, which must be outside asides, or the newest message
// outside asides without children there (later in the input among equal
// times, as their IDs are greater).
function findActiveLeafKey(
	input: ImportConversationBody,
	nodes: Map<string, TreeNode>,
): string | undefined {
	if (input.activeLeafKey !== null) {
		if (nodes.get(input.activeLeafKey)?.inAside) {
			throw new GenerationRequestError(
				"invalid_aside",
				`message ${input.activeLeafKey} is inside an aside and cannot be the active leaf`,
			);
		}
		return input.activeLeafKey;
	}
	const main = input.messages.filter(
		(message) => nodes.get(message.key)?.inAside === false,
	);
	const withChildren = new Set(
		main.flatMap((message) =>
			message.parentKey === null ? [] : [message.parentKey],
		),
	);
	let newest: ImportMessage | undefined;
	for (const message of main) {
		if (withChildren.has(message.key)) continue;
		if (newest === undefined || message.createdAt >= newest.createdAt) {
			newest = message;
		}
	}
	return newest?.key;
}
