// Unsent composer text, kept in sessionStorage so that it survives leaving
// the page and reloading it, and is dropped when the tab is closed.

const PREFIX = "caw:composer-draft:";

export const HOME_DRAFT_KEY = `${PREFIX}home`;

export function projectDraftKey(projectId: string): string {
	return `${PREFIX}project:${projectId}`;
}

export function conversationDraftKey(conversationId: string): string {
	return `${PREFIX}conversation:${conversationId}`;
}

export function asideDraftKey(
	conversationId: string,
	asideRootId: string,
): string {
	return `${PREFIX}aside:${conversationId}:${asideRootId}`;
}

// Undefined when there is no draft or sessionStorage cannot be used.
export function readDraft(key: string): string | undefined {
	try {
		return window.sessionStorage.getItem(key) ?? undefined;
	} catch {
		return undefined;
	}
}

// Empty text removes the draft. Failures are ignored: the composer keeps
// working without saving.
export function writeDraft(key: string, text: string): void {
	try {
		if (text === "") window.sessionStorage.removeItem(key);
		else window.sessionStorage.setItem(key, text);
	} catch {
		// sessionStorage is unavailable or full.
	}
}
