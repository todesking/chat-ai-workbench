import "@testing-library/jest-dom/vitest";
import { cleanup, configure } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, vi } from "vitest";
import { subscribeAppEvents } from "./api/app-event-stream.ts";
import { stopComposingEscape } from "./lib/ime.ts";
import { SIDEBAR_INLINE_QUERY } from "./lib/use-media-query.ts";

// jsdom has no EventSource. Tests reach the handlers with `appEvents` from
// test-utils.tsx.
vi.mock("./api/app-event-stream.ts", () => ({
	subscribeAppEvents: vi.fn(() => vi.fn()),
}));

// The default of 1 s for findBy* and waitFor is too short when the machine is busy.
configure({ asyncUtilTimeout: 5_000 });

afterEach(() => {
	cleanup();
	// Else the next test's page shows them; those of errors stay until closed.
	toast.dismiss();
	vi.mocked(subscribeAppEvents).mockClear();
	// Composers keep their drafts there.
	if (typeof window !== "undefined") window.sessionStorage.clear();
});

if (typeof window !== "undefined") {
	// As main.tsx does.
	stopComposingEscape();
	// jsdom implements none of these; the router scrolls on navigation, the
	// chat scrolls to new messages, toasts capture the pointer, the toaster
	// follows prefers-color-scheme and command lists observe their size.
	window.scrollTo = () => {};
	Element.prototype.scrollIntoView = () => {};
	Element.prototype.setPointerCapture = () => {};
	Element.prototype.releasePointerCapture = () => {};
	Element.prototype.hasPointerCapture = () => false;
	// Wide enough for the inline sidebar, narrower than the wide layout.
	window.matchMedia = (query: string): MediaQueryList => {
		const list = new EventTarget();
		return Object.assign(list, {
			matches: query === SIDEBAR_INLINE_QUERY,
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
