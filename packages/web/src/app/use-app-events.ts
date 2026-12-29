import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { createAppEventRefresher } from "../api/app-event-refresh.ts";
import { subscribeAppEvents } from "../api/app-event-stream.ts";
import { useAwaitsReplyOrTitle } from "./use-awaits-reply-or-title.ts";

export const RECONNECT_INITIAL_DELAY_MS = 1000;
export const RECONNECT_MAX_DELAY_MS = 30_000;

// Keeps the fetched data up to date with the application's events. A hidden
// page is connected only while its conversation awaits a reply or a title, to
// show the title in the browser tab: browsers allow about six HTTP/1.1
// connections per origin, which hidden tabs would use up.
export function useAppEvents() {
	const queryClient = useQueryClient();
	const awaits = useAwaitsReplyOrTitle();
	const awaitsRef = useRef(awaits);
	const updateRef = useRef(() => {});
	useEffect(() => {
		let disconnect: (() => void) | undefined;

		const connect = () => {
			const refresher = createAppEventRefresher(queryClient);
			let close = () => {};
			let retry: ReturnType<typeof setTimeout> | undefined;
			let delay = RECONNECT_INITIAL_DELAY_MS;
			const subscribe = () => {
				close = subscribeAppEvents({
					onOpen: () => {
						delay = RECONNECT_INITIAL_DELAY_MS;
						refresher.refreshAll();
					},
					onEvent: refresher.onEvent,
					onDrop: refresher.refreshHealth,
					onFail: () => {
						refresher.refreshHealth();
						retry = setTimeout(subscribe, delay);
						delay = Math.min(delay * 2, RECONNECT_MAX_DELAY_MS);
					},
				});
			};
			subscribe();
			return () => {
				clearTimeout(retry);
				close();
				refresher.dispose();
			};
		};

		const close = () => {
			disconnect?.();
			disconnect = undefined;
		};
		const update = () => {
			if (document.visibilityState === "visible" || awaitsRef.current) {
				disconnect ??= connect();
			} else {
				close();
			}
		};
		const onVisibilityChange = () => {
			// A connection kept while hidden is made anew too, as it may have been
			// lost unnoticed: opening it fetches everything again.
			if (document.visibilityState === "visible") close();
			update();
		};
		update();
		updateRef.current = update;
		document.addEventListener("visibilitychange", onVisibilityChange);
		return () => {
			document.removeEventListener("visibilitychange", onVisibilityChange);
			close();
		};
	}, [queryClient]);

	// After the effect that sets `updateRef`.
	useEffect(() => {
		awaitsRef.current = awaits;
		updateRef.current();
	}, [awaits]);
}
