import { type ParsedLocation, useRouter } from "@tanstack/react-router";
import { type RefObject, useEffect } from "react";

export const MAIN_ID = "app-main";

// Identifies a history entry (kept across reloads by the history state).
export function historyKey(location: ParsedLocation): string {
	return location.state.__TSR_key ?? location.href;
}

// Restores the layout's scrolling `main` when coming back to a history entry
// (back link, browser back or forward). Scrolling it to the top on other
// navigations is left to the router's `scrollToTopSelectors`, whose listener
// is registered when the router is created and so runs before this one.
export function useMainScrollRestoration(
	main: RefObject<HTMLElement | null>,
): void {
	const router = useRouter();
	useEffect(() => {
		const positions = new Map<string, number>();
		const stopSaving = router.subscribe("onBeforeLoad", (event) => {
			if (event.fromLocation === undefined || main.current === null) return;
			positions.set(historyKey(event.fromLocation), main.current.scrollTop);
		});
		const stopRestoring = router.subscribe("onRendered", (event) => {
			const top = positions.get(historyKey(event.toLocation));
			if (top !== undefined && main.current !== null) {
				main.current.scrollTop = top;
			}
		});
		return () => {
			stopSaving();
			stopRestoring();
		};
	}, [router, main]);
}
