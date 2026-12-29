import { useSyncExternalStore } from "react";

export type ColorScheme = "light" | "dark";

export const DARK_QUERY = "(prefers-color-scheme: dark)";

// The scheme the design tokens use: `data-theme` on <html> when set, else
// prefers-color-scheme (see `@custom-variant dark` in index.css).
export function currentColorScheme(): ColorScheme {
	const theme = document.documentElement.dataset.theme;
	if (theme === "light" || theme === "dark") return theme;
	return window.matchMedia(DARK_QUERY).matches ? "dark" : "light";
}

function subscribe(onChange: () => void): () => void {
	const list = window.matchMedia(DARK_QUERY);
	list.addEventListener("change", onChange);
	const observer = new MutationObserver(onChange);
	observer.observe(document.documentElement, {
		attributes: true,
		attributeFilter: ["data-theme"],
	});
	return () => {
		observer.disconnect();
		list.removeEventListener("change", onChange);
	};
}

export function useColorScheme(): ColorScheme {
	return useSyncExternalStore(
		subscribe,
		currentColorScheme,
		(): ColorScheme => "light",
	);
}
