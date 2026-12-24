import { readStored, writeStored } from "../../lib/storage.ts";

// Whether the conversation page shows its table of contents beside the main
// thread on wide screens, kept in localStorage.

const KEY = "caw:conversation-toc";

export function readTocShown(): boolean {
	return readStored("local", KEY) === "true";
}

export function writeTocShown(shown: boolean): void {
	writeStored("local", KEY, shown ? "true" : undefined);
}
