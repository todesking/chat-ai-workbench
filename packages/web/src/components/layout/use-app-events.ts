import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { createAppEventRefresher } from "../../lib/app-event-refresh.ts";
import { subscribeAppEvents } from "../../lib/app-event-stream.ts";

export const RECONNECT_INITIAL_DELAY_MS = 1000;
export const RECONNECT_MAX_DELAY_MS = 30_000;

// Keeps the fetched data up to date with the application's events. Connected
// only while the page is visible: browsers allow about six HTTP/1.1
// connections per origin, which hidden tabs would use up.
export function useAppEvents() {
	const queryClient = useQueryClient();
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

		const update = () => {
			if (document.visibilityState === "hidden") {
				disconnect?.();
				disconnect = undefined;
			} else {
				disconnect ??= connect();
			}
		};
		update();
		document.addEventListener("visibilitychange", update);
		return () => {
			document.removeEventListener("visibilitychange", update);
			disconnect?.();
		};
	}, [queryClient]);
}
