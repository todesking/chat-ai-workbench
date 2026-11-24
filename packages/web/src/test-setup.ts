import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

afterEach(() => {
	cleanup();
});

if (typeof window !== "undefined") {
	// jsdom implements neither; the router scrolls on navigation and the
	// toaster follows prefers-color-scheme.
	window.scrollTo = () => {};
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
