import { getRouteApi } from "@tanstack/react-router";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { searchQuery } from "../../api/queries.ts";
import { LoadError } from "../../components/common/load-error.tsx";
import { LoadMoreButton } from "../../components/common/load-more-button.tsx";
import { Page, Placeholder } from "../../components/common/page.tsx";
import { Input } from "../../components/ui/input.tsx";
import { useKeptError } from "../../lib/use-kept-error.ts";
import { usePagedQuery } from "../../lib/use-paged-query.ts";
import {
	SEARCH_DEBOUNCE_MS,
	validateSearchPageSearch,
} from "./search-links.ts";
import { SearchResult } from "./search-result.tsx";
import { hasSearchTerms } from "./search-terms.ts";

const route = getRouteApi("/search");

// The text box's value, written to `q` in the URL a moment after typing
// stops, and following `q` when it changes otherwise (back and forward, the
// sidebar's search box).
function useQueryInput(q: string) {
	const navigate = route.useNavigate();
	const [input, setInput] = useState(q);
	const written = useRef(q);

	useEffect(() => {
		if (q !== written.current) setInput(q);
		written.current = q;
	}, [q]);

	useEffect(() => {
		if (input === q) return;
		const timer = setTimeout(() => {
			written.current = input;
			void navigate({
				search: input === "" ? {} : { q: input },
				replace: true,
			});
		}, SEARCH_DEBOUNCE_MS);
		return () => clearTimeout(timer);
	}, [input, q, navigate]);

	return [input, setInput] as const;
}

function Results({ q }: { q: string }) {
	const results = usePagedQuery(searchQuery(q));
	const { items } = results;
	const error = useKeptError(results.error, q);
	// A failed query fetched again has no results of its own: it is pending, or
	// shows those of the query before it.
	if (error !== null && (items === undefined || results.isPlaceholderData)) {
		return <LoadError message="Could not search" error={error} />;
	}

	let body: ReactNode;
	if (results.isPending) body = <Placeholder>Searching...</Placeholder>;
	else if (items === undefined) body = null;
	else if (items.length === 0) {
		body = <Placeholder>No conversations match.</Placeholder>;
	} else {
		// The shown results may still be the previous query's while the next
		// loads; their links carry the query they were found with.
		const shownQ = results.data?.pages[0]?.q ?? q;
		body = (
			<ul aria-label="Search results" className="flex flex-col gap-3">
				{items.map((item) => (
					<SearchResult key={item.conversation.id} item={item} q={shownQ} />
				))}
			</ul>
		);
	}

	return (
		<>
			{body}
			<LoadError message="Could not search" error={results.error} />
			<LoadMoreButton list={results} className="self-center" />
		</>
	);
}

export function SearchPage() {
	// The router keeps unvalidated keys from the URL alongside the validated
	// ones, so the search is validated again here.
	const { q = "" } = route.useSearch({ select: validateSearchPageSearch });
	const [input, setInput] = useQueryInput(q);
	const inputRef = useRef<HTMLInputElement>(null);

	useEffect(() => {
		inputRef.current?.focus();
	}, []);

	return (
		<Page title="Search">
			<Input
				ref={inputRef}
				type="search"
				aria-label="Search query"
				placeholder="Search conversations"
				value={input}
				onChange={(event) => setInput(event.target.value)}
			/>
			{hasSearchTerms(q) ? (
				<Results q={q} />
			) : (
				<Placeholder>
					Find conversations by words in their titles and messages, on every
					branch and in asides. Conversations containing all the words are
					listed, newest first; put a phrase in double quotes to search for it
					as a whole.
				</Placeholder>
			)}
		</Page>
	);
}
