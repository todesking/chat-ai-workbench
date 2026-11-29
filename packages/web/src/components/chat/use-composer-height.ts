import { useCallback } from "react";

export const COMPOSER_HEIGHT_PROPERTY = "--composer-height";

// Keeps `--composer-height` on the composer box's parent in sync with the
// box's height, so that sticky elements above it can use it as their bottom
// offset. Written to the style directly to avoid re-rendering on resizes.
export function useComposerHeight() {
	return useCallback((element: HTMLElement | null) => {
		const target = element?.parentElement;
		if (
			element == null ||
			target == null ||
			typeof ResizeObserver === "undefined"
		) {
			return;
		}
		const observer = new ResizeObserver((entries) => {
			const entry = entries.at(-1);
			if (entry === undefined) return;
			const height =
				entry.borderBoxSize?.[0]?.blockSize ??
				element.getBoundingClientRect().height;
			target.style.setProperty(COMPOSER_HEIGHT_PROPERTY, `${height}px`);
		});
		observer.observe(element);
		return () => {
			observer.disconnect();
			target.style.removeProperty(COMPOSER_HEIGHT_PROPERTY);
		};
	}, []);
}
