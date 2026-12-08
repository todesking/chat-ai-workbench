import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

afterEach(() => {
	cleanup();
	// Composers keep their drafts there.
	if (typeof window !== "undefined") window.sessionStorage.clear();
});

if (typeof window !== "undefined") {
	// jsdom implements none of these; the router scrolls on navigation, the
	// chat scrolls to new messages, toasts capture the pointer, the toaster
	// follows prefers-color-scheme and command lists observe their size.
	window.scrollTo = () => {};
	Element.prototype.scrollIntoView = () => {};
	Element.prototype.setPointerCapture = () => {};
	Element.prototype.releasePointerCapture = () => {};
	Element.prototype.hasPointerCapture = () => false;
	window.matchMedia = (query: string): MediaQueryList => {
		const list = new EventTarget();
		return Object.assign(list, {
			matches: false,
			media: query,
			onchange: null,
			addListener: () => {},
			removeListener: () => {},
		});
	};
	window.ResizeObserver ??= class {
		observe() {}
		unobserve() {}
		disconnect() {}
	};
}
