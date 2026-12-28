// Indented JSON of a value or of a JSON text; other text as it is.
export function prettyJson(value: unknown): string {
	if (typeof value === "string") {
		try {
			return JSON.stringify(JSON.parse(value), null, 2);
		} catch {
			return value;
		}
	}
	return JSON.stringify(value, null, 2);
}

// "1 aside", "3 asides".
export function countLabel(count: number, noun: string): string {
	return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

const MONTH_DAY = { month: "short", day: "numeric" } as const;
const DATE = { year: "numeric", ...MONTH_DAY } as const;
// The same 24-hour time in every language, which `timeStyle` does not give:
// it has hours of one digit in some.
const TIME = {
	hour: "2-digit",
	minute: "2-digit",
	hourCycle: "h23",
} as const;

export function formatDateTime(ms: number): string {
	return new Date(ms).toLocaleString(undefined, { ...DATE, ...TIME });
}

// To the second.
export function formatTimestamp(ms: number): string {
	return new Date(ms).toLocaleString(undefined, {
		...DATE,
		...TIME,
		second: "2-digit",
	});
}

// Longer ago than this, a day needs its year.
const YEARLESS_MS = 180 * 86_400_000;

// For lists: the day and the time to the minute, or the date alone when that
// is long ago.
export function formatShortTimestamp(ms: number, now = Date.now()): string {
	return new Date(ms).toLocaleString(
		undefined,
		Math.abs(now - ms) <= YEARLESS_MS ? { ...MONTH_DAY, ...TIME } : DATE,
	);
}
