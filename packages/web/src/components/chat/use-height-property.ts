import { useCallback } from "react";

// Keeps the CSS variable `property` on the parent of the element given to the
// returned ref in sync with the element's height, for the elements placed
// around it. Set as soon as the element is there, so that the page's layout
// effects can scroll by it. Written to the style directly to avoid
// re-rendering on resizes.
export function useHeightProperty(property: `--${string}`) {
	return useCallback(
		(element: HTMLElement | null) => {
			const target = element?.parentElement;
			if (
				element == null ||
				target == null ||
				typeof ResizeObserver === "undefined"
			) {
				return;
			}
			const write = (height: number) =>
				target.style.setProperty(property, `${height}px`);
			write(element.getBoundingClientRect().height);
			const observer = new ResizeObserver((entries) => {
				const entry = entries.at(-1);
				if (entry === undefined) return;
				write(
					entry.borderBoxSize?.[0]?.blockSize ??
						element.getBoundingClientRect().height,
				);
			});
			observer.observe(element);
			return () => {
				observer.disconnect();
				target.style.removeProperty(property);
			};
		},
		[property],
	);
}
