// Sidebar sections folded by the user, kept in localStorage.

const PREFIX = "caw:sidebar-collapsed:";

export const PROJECTS_SECTION = "projects";

// False when nothing is stored or localStorage cannot be used.
export function readCollapsed(section: string): boolean {
	try {
		return window.localStorage.getItem(PREFIX + section) === "true";
	} catch {
		return false;
	}
}

export function writeCollapsed(section: string, collapsed: boolean): void {
	try {
		if (collapsed) window.localStorage.setItem(PREFIX + section, "true");
		else window.localStorage.removeItem(PREFIX + section);
	} catch {
		// localStorage is unavailable or full.
	}
}
