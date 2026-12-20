import { and, desc, eq, isNull, lt, or, type SQL, sql } from "drizzle-orm";
import { stripCitationMarkers } from "../shared/citations.ts";
import type { MessageAside } from "../shared/conversation.ts";
import {
	type ConversationSearchHit,
	highlightSegments,
	SEARCH_QUERY_MAX_LENGTH,
	SEARCH_QUERY_MAX_TERMS,
	type SearchSegment,
	splitSearchQuery,
} from "../shared/search.ts";
import {
	type ConversationWithStatus,
	withConversationStatus,
} from "./conversations.ts";
import {
	type CursorConditions,
	checkPageSize,
	decodeCursor,
	encodeCursor,
} from "./cursor.ts";
import type { Db } from "./database.ts";
import { RepositoryError } from "./errors.ts";
import { conversations, messages } from "./schema.ts";

export type SearchConversationsOptions = {
	query: string;
	cursor?: string;
	limit?: number;
};

export type ConversationSearchItem = {
	conversation: ConversationWithStatus;
	// The title's segments when a term occurs in it, otherwise null.
	title: SearchSegment[] | null;
	// The number of messages in which a term occurs.
	hitCount: number;
	// The oldest of those messages.
	hits: ConversationSearchHit[];
};

export type ConversationSearchResult = {
	items: ConversationSearchItem[];
	nextCursor: string | undefined;
};

export const DEFAULT_SEARCH_PAGE_SIZE = 20;
export const MAX_SEARCH_PAGE_SIZE = 50;
const HITS_PER_CONVERSATION = 3;
const SNIPPET_LENGTH = 200;

// The terms of a query (see splitSearchQuery), throwing invalid_query when
// there are none, too many, or the query is too long.
export function parseSearchQuery(query: string): string[] {
	if (query.length > SEARCH_QUERY_MAX_LENGTH) {
		throw new RepositoryError(
			"invalid_query",
			`query must be at most ${SEARCH_QUERY_MAX_LENGTH} characters`,
		);
	}
	const terms = splitSearchQuery(query);
	if (terms.length === 0) {
		throw new RepositoryError("invalid_query", "query has no terms");
	}
	if (terms.length > SEARCH_QUERY_MAX_TERMS) {
		throw new RepositoryError(
			"invalid_query",
			`query must have at most ${SEARCH_QUERY_MAX_TERMS} terms`,
		);
	}
	return terms;
}

// Whether a term is looked up in a trigram index (FTS5 needs three code
// points); shorter terms are found by scanning the bodies with LIKE.
export function usesTrigramIndex(term: string): boolean {
	return [...term].length >= 3;
}

// The term as an FTS5 phrase, for MATCH.
export function ftsPhrase(term: string): string {
	return `"${term.replaceAll('"', '""')}"`;
}

// Whether the column contains the term, with LIKE.
export function likeContains(column: SQL, term: string): SQL {
	return sql`${column} like ${`%${term.replace(/[\\%_]/g, "\\$&")}%`} escape '\\'`;
}

// The search_documents rows (alias d) containing the term.
function termCondition(term: string): SQL {
	if (usesTrigramIndex(term)) {
		return sql`d.id in (select rowid from search_fts where search_fts match ${ftsPhrase(term)})`;
	}
	return likeContains(sql`d.body`, term);
}

// Conversations (not in the trash) in which every term occurs in the title or
// a message, most recently updated first, with the occurrences of the terms
// in each.
export function searchConversations(
	db: Db,
	options: SearchConversationsOptions,
): ConversationSearchResult {
	const limit = options.limit ?? DEFAULT_SEARCH_PAGE_SIZE;
	checkPageSize(limit);
	if (limit > MAX_SEARCH_PAGE_SIZE) {
		throw new RangeError(`limit must be at most ${MAX_SEARCH_PAGE_SIZE}`);
	}
	const terms = parseSearchQuery(options.query);
	const cursorConditions: CursorConditions = ["search", terms];
	const after =
		options.cursor === undefined
			? undefined
			: decodeCursor(options.cursor, cursorConditions);
	const conditions = terms.map(termCondition);
	const termHits = sql.join(
		conditions.map(
			(condition, i) =>
				sql`select ${i} as term, d.conversation_id from search_documents d where ${condition}`,
		),
		sql` union all `,
	);
	const matching = sql`${conversations.id} in (select conversation_id from (${termHits}) group by conversation_id having count(distinct term) = ${terms.length})`;
	const rows = db
		.select()
		.from(conversations)
		.where(
			and(
				isNull(conversations.deletedAt),
				matching,
				after === undefined
					? undefined
					: or(
							lt(conversations.updatedAt, after.key),
							and(
								eq(conversations.updatedAt, after.key),
								lt(conversations.id, after.id),
							),
						),
			),
		)
		.orderBy(desc(conversations.updatedAt), desc(conversations.id))
		.limit(limit + 1)
		.all();
	const page = rows.slice(0, limit);
	const last = page.at(-1);
	const documents = matchingDocuments(
		db,
		page.map((c) => c.id),
		conditions,
	);
	const items = page.map((conversation) => {
		const docs = documents.get(conversation.id);
		const messageDocs = docs?.messages ?? [];
		const shown = messageDocs.slice(0, HITS_PER_CONVERSATION);
		const placeOf =
			shown.length === 0
				? undefined
				: placeResolver(db, conversation.id, conversation.activeLeafId);
		return {
			conversation: withConversationStatus(db, conversation),
			title: docs?.title == null ? null : highlightSegments(docs.title, terms),
			hitCount: messageDocs.length,
			hits: shown.map(
				(d): ConversationSearchHit => ({
					messageId: d.messageId,
					role: d.role,
					createdAt: d.createdAt,
					segments: highlightSegments(stripCitationMarkers(d.body), terms, {
						maxLength: SNIPPET_LENGTH,
					}),
					...(placeOf?.(d.messageId) ?? {
						branch: "other",
						asideSource: null,
					}),
				}),
			),
		};
	});
	return {
		items,
		nextCursor:
			rows.length > limit && last !== undefined
				? encodeCursor({ key: last.updatedAt, id: last.id }, cursorConditions)
				: undefined,
	};
}

type MatchingDocuments = {
	// The title, when a term occurs in it.
	title: string | null;
	// Oldest first.
	messages: {
		messageId: string;
		body: string;
		role: "user" | "assistant";
		createdAt: number;
	}[];
};

// The title and message documents of the conversations in which any of the
// terms occurs, by conversation.
function matchingDocuments(
	db: Db,
	conversationIds: string[],
	conditions: SQL[],
): Map<string, MatchingDocuments> {
	const result = new Map<string, MatchingDocuments>();
	if (conversationIds.length === 0) return result;
	const rows = db.all<{
		conversation_id: string;
		message_id: string | null;
		body: string;
		role: "user" | "assistant" | null;
		created_at: number | null;
	}>(sql`
		select d.conversation_id, d.message_id, d.body, m.role, m.created_at
		from search_documents d left join messages m on m.id = d.message_id
		where d.conversation_id in (${sql.join(
			conversationIds.map((id) => sql`${id}`),
			sql`, `,
		)}) and (${sql.join(conditions, sql` or `)})
		order by m.created_at, m.id
	`);
	for (const row of rows) {
		let docs = result.get(row.conversation_id);
		if (docs === undefined) {
			docs = { title: null, messages: [] };
			result.set(row.conversation_id, docs);
		}
		if (row.message_id === null) {
			docs.title = row.body;
		} else if (row.role !== null && row.created_at !== null) {
			docs.messages.push({
				messageId: row.message_id,
				body: row.body,
				role: row.role,
				createdAt: row.created_at,
			});
		}
	}
	return result;
}

type HitPlace = Pick<ConversationSearchHit, "branch" | "asideSource">;

// Reads the conversation's tree once and returns where a message is in it.
function placeResolver(
	db: Db,
	conversationId: string,
	activeLeafId: string | null,
): (messageId: string) => HitPlace | null {
	const tree = new Map(
		db
			.select({
				id: messages.id,
				parentId: messages.parentId,
				aside: messages.aside,
			})
			.from(messages)
			.where(eq(messages.conversationId, conversationId))
			.all()
			.map(
				(
					m,
				): [
					string,
					{ parentId: string | null; aside: MessageAside | null },
				] => [m.id, m],
			),
	);
	const activePath = new Set<string>();
	for (
		let id = activeLeafId;
		id !== null && !activePath.has(id);
		id = tree.get(id)?.parentId ?? null
	) {
		if (!tree.has(id)) break;
		activePath.add(id);
	}
	return (messageId) => {
		if (!tree.has(messageId)) return null;
		let outerAsideRoot: { parentId: string } | undefined;
		const visited = new Set<string>();
		for (
			let id: string | null = messageId;
			id !== null && !visited.has(id);
			id = tree.get(id)?.parentId ?? null
		) {
			visited.add(id);
			const node = tree.get(id);
			if (node === undefined) break;
			if (node.aside !== null && node.parentId !== null) {
				outerAsideRoot = { parentId: node.parentId };
			}
		}
		if (outerAsideRoot !== undefined) {
			return {
				branch: "aside",
				asideSource: {
					id: outerAsideRoot.parentId,
					onActiveBranch: activePath.has(outerAsideRoot.parentId),
				},
			};
		}
		return {
			branch: activePath.has(messageId) ? "active" : "other",
			asideSource: null,
		};
	};
}
