import { splitSearchQuery } from "@caw/core/shared";

// Whether the query has a term to search for (blank queries are not sent).
export function hasSearchTerms(q: string | undefined): q is string {
	return q !== undefined && splitSearchQuery(q).length > 0;
}
