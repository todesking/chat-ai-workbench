import { useInfiniteQuery } from "@tanstack/react-query";
import { getRouteApi } from "@tanstack/react-router";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { LoadError } from "../components/common/load-error.tsx";
import { Page, Placeholder } from "../components/common/page.tsx";
import { SearchResult } from "../components/search/search-result.tsx";
import { Button } from "../components/ui/button.tsx";
import { Input } from "../components/ui/input.tsx";
import { searchQuery } from "../lib/queries.ts";
import {
	SEARCH_DEBOUNCE_MS,
	validateSearchPageSearch,
} from "../lib/search-page.ts";
import { hasSearchTerms } from "../lib/search-terms.ts";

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
	const results = useInfiniteQuery(searchQuery(q));
	const items = results.data?.pages.flatMap((page) => page.items);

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
			{results.hasNextPage && (
				<Button
					type="button"
					variant="outline"
					className="self-center"
					disabled={results.isFetchingNextPage}
					onClick={() => void results.fetchNextPage()}
				>
					{results.isFetchingNextPage ? "Loading..." : "Load more"}
				</Button>
			)}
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
