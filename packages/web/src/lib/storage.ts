// The browser's storages, whose access may throw (blocked by the browser's
// settings, or full). The app keeps working without what it could not save.

export type StorageArea = "local" | "session";

function storage(area: StorageArea): Storage {
	return area === "local" ? window.localStorage : window.sessionStorage;
}

// Undefined when nothing is stored or the storage cannot be used.
export function readStored(area: StorageArea, key: string): string | undefined {
	try {
		return storage(area).getItem(key) ?? undefined;
	} catch {
		return undefined;
	}
}

// Undefined removes the value. Failures are ignored.
export function writeStored(
	area: StorageArea,
	key: string,
	value: string | undefined,
): void {
	try {
		if (value === undefined) storage(area).removeItem(key);
		else storage(area).setItem(key, value);
	} catch {
		// The storage is unavailable or full.
	}
}
