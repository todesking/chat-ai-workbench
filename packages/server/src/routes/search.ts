import { searchConversations } from "@caw/core";
import { createRoute, z } from "@hono/zod-openapi";
import { type AppDeps, createRouter, errorResponses } from "../router.ts";
import { SearchPageSchema } from "../schemas.ts";
import { conversationSummaryView } from "../views.ts";

const searchRoute = createRoute({
	method: "get",
	path: "/search",
	tags: ["search"],
	summary: "Search conversations by title and message text",
	description:
		"The query is split into terms by whitespace; a term in double quotes is a phrase. A conversation matches when every term occurs in its title or in the `text` parts of its messages (a term may occur in different messages), on every branch and in asides; conversations in the trash are not searched. Matching ignores ASCII case. Conversations are ordered by `updatedAt` descending. An empty query, one with too many terms or one that is too long is a 400 `invalid_query`. A cursor is valid only with the terms it was returned for (otherwise 400 `invalid_cursor`); `limit` may change.",
	request: {
		query: z.object({
			q: z.string().min(1),
			cursor: z.string().min(1).optional(),
			limit: z.coerce.number().int().min(1).max(50).optional(),
		}),
	},
	responses: {
		200: {
			description: "A page of matching conversations with their hits",
			content: { "application/json": { schema: SearchPageSchema } },
		},
		...errorResponses({ 400: ["invalid_query", "invalid_cursor"] }),
	},
});

export function searchRoutes(deps: AppDeps) {
	const { db } = deps;
	return createRouter().openapi(searchRoute, (c) => {
		const { q, cursor, limit } = c.req.valid("query");
		const page = searchConversations(db, { query: q, cursor, limit });
		return c.json(
			{
				items: page.items.map((item) => ({
					...item,
					conversation: conversationSummaryView(item.conversation),
				})),
				nextCursor: page.nextCursor ?? null,
			},
			200,
		);
	});
}
