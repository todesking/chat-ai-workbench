const BOM = [0xef, 0xbb, 0xbf];

// The bytes without a leading BOM and the text they hold, or undefined when
// they are not valid UTF-8.
export function decodeUtf8(
	bytes: Uint8Array,
): { body: Uint8Array; text: string } | undefined {
	const body = BOM.every((byte, i) => bytes[i] === byte)
		? bytes.subarray(BOM.length)
		: bytes;
	try {
		const decoder = new TextDecoder("utf-8", {
			fatal: true,
			ignoreBOM: true,
		});
		return { body, text: decoder.decode(body) };
	} catch {
		return undefined;
	}
}
