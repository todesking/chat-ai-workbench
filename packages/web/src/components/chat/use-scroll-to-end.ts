import { useCallback, useLayoutEffect, useRef } from "react";

// Scrolls to the end when messages are added, and while content streams in
// as long as the end is in view.
export function useScrollToEnd(messageCount: number, contentVersion: unknown) {
	const end = useRef<HTMLDivElement | null>(null);
	const atEnd = useRef(true);
	const lastCount = useRef(0);

	const endRef = useCallback((element: HTMLDivElement | null) => {
		end.current = element;
		if (element === null || typeof IntersectionObserver === "undefined") {
			return;
		}
		const observer = new IntersectionObserver((entries) => {
			atEnd.current = entries.some((entry) => entry.isIntersecting);
		});
		observer.observe(element);
		return () => {
			observer.disconnect();
			end.current = null;
		};
	}, []);

	// biome-ignore lint/correctness/useExhaustiveDependencies: contentVersion only triggers the effect
	useLayoutEffect(() => {
		const added = messageCount !== lastCount.current;
		lastCount.current = messageCount;
		if (added || atEnd.current) end.current?.scrollIntoView({ block: "end" });
	}, [messageCount, contentVersion]);

	return endRef;
}
