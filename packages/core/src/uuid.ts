let lastTs = -1;
let counter = 0;
const ROLLBACK_TOLERANCE_MS = 10_000;

// RFC 9562 Method 1: a 12-bit counter in rand_a keeps IDs monotonic within a millisecond.
export function uuidv7(now: number = Date.now()): string {
	let ts = now;
	if (ts <= lastTs && lastTs - ts < ROLLBACK_TOLERANCE_MS) {
		ts = lastTs;
		counter++;
		if (counter > 0xfff) {
			ts++;
			counter = 0;
			lastTs = ts;
		}
	} else {
		counter = Math.floor(Math.random() * 0x400);
		lastTs = ts;
	}
	const bytes = new Uint8Array(16);
	crypto.getRandomValues(bytes);
	for (let i = 5; i >= 0; i--) {
		bytes[i] = ts % 256;
		ts = Math.floor(ts / 256);
	}
	bytes[6] = 0x70 | (counter >> 8);
	bytes[7] = counter & 0xff;
	bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
	const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(
		"",
	);
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
