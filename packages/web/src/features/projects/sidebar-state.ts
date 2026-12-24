import { readStored, writeStored } from "../../lib/storage.ts";

// Sidebar sections folded by the user, kept in localStorage.

const PREFIX = "caw:sidebar-collapsed:";

export const PROJECTS_SECTION = "projects";

export function readCollapsed(section: string): boolean {
	return readStored("local", PREFIX + section) === "true";
}

export function writeCollapsed(section: string, collapsed: boolean): void {
	writeStored("local", PREFIX + section, collapsed ? "true" : undefined);
}
