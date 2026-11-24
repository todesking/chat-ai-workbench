import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

afterEach(() => {
	cleanup();
});

if (typeof window !== "undefined") {
	// jsdom implements none of these; the router scrolls on navigation, the
	// chat scrolls to new messages, toasts capture the pointer and the toaster
	// follows prefers-color-scheme.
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
}
