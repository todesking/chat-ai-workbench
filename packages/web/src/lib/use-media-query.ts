import { useCallback, useSyncExternalStore } from "react";

// Tailwind's `md` breakpoint: the sidebar is shown beside the page from it.
export const SIDEBAR_INLINE_QUERY = "(min-width: 48rem)";

// Tailwind's `lg` breakpoint.
export const WIDE_LAYOUT_QUERY = "(min-width: 64rem)";

// Touch screens: the `no-hover` variant of index.css.
export const NO_HOVER_QUERY = "(hover: none)";

export function useMediaQuery(query: string): boolean {
	const subscribe = useCallback(
		(onChange: () => void) => {
			const list = window.matchMedia(query);
			list.addEventListener("change", onChange);
			return () => list.removeEventListener("change", onChange);
		},
		[query],
	);
	return useSyncExternalStore(
		subscribe,
		() => window.matchMedia(query).matches,
		() => false,
	);
}
