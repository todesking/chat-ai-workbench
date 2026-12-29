import type { GenerationSummary } from "../../api/types.ts";
import { LoadError } from "../../components/common/load-error.tsx";
import { LoadMoreButton } from "../../components/common/load-more-button.tsx";
import { Placeholder } from "../../components/common/page.tsx";
import type { usePagedQuery } from "../../lib/use-paged-query.ts";
import {
	GenerationTable,
	type GenerationTableProps,
} from "./generation-table.tsx";

// The generations loaded by `list`, or why there are none, and the button that
// loads more.
export function GenerationList({
	list,
	...table
}: {
	list: Omit<ReturnType<typeof usePagedQuery>, "data" | "items"> & {
		items: GenerationSummary[] | undefined;
	};
} & Omit<GenerationTableProps, "generations">) {
	return (
		<>
			{list.isPending && <Placeholder>Loading…</Placeholder>}
			{list.items?.length === 0 && <Placeholder>No generations.</Placeholder>}
			{list.items !== undefined && list.items.length > 0 && (
				<GenerationTable generations={list.items} {...table} />
			)}
			<LoadError message="Could not load the generations" error={list.error} />
			<LoadMoreButton list={list} className="self-center" />
		</>
	);
}
