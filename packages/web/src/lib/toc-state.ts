// Whether the conversation page shows its table of contents beside the main
// thread on wide screens, kept in localStorage.

const KEY = "caw:conversation-toc";

// False when nothing is stored or localStorage cannot be used.
export function readTocShown(): boolean {
	try {
		return window.localStorage.getItem(KEY) === "true";
	} catch {
		return false;
	}
}

export function writeTocShown(shown: boolean): void {
	try {
		if (shown) window.localStorage.setItem(KEY, "true");
		else window.localStorage.removeItem(KEY);
	} catch {
		// localStorage is unavailable or full.
	}
}
