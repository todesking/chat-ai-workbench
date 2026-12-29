import { type ColorScheme, DARK_QUERY } from "./use-color-scheme.ts";

// How long a scheme must have been shown to count as the device's own.
const SETTLED_MS = 1_000;

// Keeps the page in the scheme it was shown in while it is hidden, with
// `data-theme` on <html>. iOS seems to switch prefers-color-scheme back and
// forth when an app goes to the background, to take pictures of it in both
// schemes, and the page would come back painted in the other one.
// Returns a function that stops it.
export function holdColorSchemeWhileHidden(): () => void {
	const root = document.documentElement;
	const list = window.matchMedia(DARK_QUERY);
	const preferred = (): ColorScheme => (list.matches ? "dark" : "light");

	let shown = preferred();
	let shownSince = Number.NEGATIVE_INFINITY;
	// The last scheme shown long enough, as the switch may come before the page
	// is told that it is hidden.
	let settled = shown;

	const settle = () => {
		if (performance.now() - shownSince >= SETTLED_MS) settled = shown;
	};
	const show = () => {
		const scheme = preferred();
		if (scheme === shown) return;
		settle();
		shown = scheme;
		shownSince = performance.now();
	};
	const onChange = () => {
		if (document.visibilityState === "visible") show();
	};
	const onVisibilityChange = () => {
		if (document.visibilityState === "visible") {
			delete root.dataset.theme;
			show();
		} else {
			// Not from `list`, which may have switched already.
			settle();
			shown = settled;
			root.dataset.theme = shown;
		}
	};

	list.addEventListener("change", onChange);
	document.addEventListener("visibilitychange", onVisibilityChange);
	return () => {
		list.removeEventListener("change", onChange);
		document.removeEventListener("visibilitychange", onVisibilityChange);
	};
}
