import type { ComponentProps } from "react";
import { Button } from "../ui/button.tsx";

// Loads the next page of a list (from `usePagedQuery`); nothing when there is
// none.
export function LoadMoreButton({
	list,
	variant = "outline",
	size,
	className,
}: {
	list: {
		hasNextPage: boolean;
		loadingMore: boolean;
		loadMore: () => Promise<void>;
	};
} & Pick<ComponentProps<typeof Button>, "variant" | "size" | "className">) {
	if (!list.hasNextPage) return null;
	return (
		<Button
			type="button"
			variant={variant}
			size={size}
			className={className}
			disabled={list.loadingMore}
			onClick={() => void list.loadMore()}
		>
			{list.loadingMore ? "Loading..." : "Load more"}
		</Button>
	);
}
