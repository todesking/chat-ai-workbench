import type { ByteStreamReader, ToolFetchResponse } from "./types.ts";

export async function discardBody(response: ToolFetchResponse): Promise<void> {
	try {
		await response.body?.getReader().cancel();
	} catch {
		// The body is not needed.
	}
}

function concat(chunks: Uint8Array[], total: number): Uint8Array {
	const result = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		result.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return result;
}

// Reads the whole body, throwing the error made by `tooLarge` once it
// exceeds `maxBytes`, or the signal's reason when it is aborted.
export async function readBody(
	response: ToolFetchResponse,
	maxBytes: number,
	signal: AbortSignal,
	tooLarge: () => Error,
): Promise<Uint8Array> {
	if (response.body === null) return new Uint8Array();
	const reader: ByteStreamReader = response.body.getReader();
	const onAbort = () => {
		reader.cancel(signal.reason).catch(() => {});
	};
	signal.addEventListener("abort", onAbort);
	try {
		const chunks: Uint8Array[] = [];
		let total = 0;
		while (true) {
			signal.throwIfAborted();
			const chunk = await reader.read();
			signal.throwIfAborted();
			if (chunk.done) break;
			total += chunk.value.byteLength;
			if (total > maxBytes) {
				await reader.cancel().catch(() => {});
				throw tooLarge();
			}
			chunks.push(chunk.value);
		}
		return concat(chunks, total);
	} finally {
		signal.removeEventListener("abort", onAbort);
	}
}

// Like readBody, but does not read a body whose content-length already
// exceeds `maxBytes`.
export async function readBodyWithin(
	response: ToolFetchResponse,
	maxBytes: number,
	signal: AbortSignal,
	tooLarge: () => Error,
): Promise<Uint8Array> {
	const contentLength = Number(response.headers.get("content-length"));
	if (Number.isFinite(contentLength) && contentLength > maxBytes) {
		await discardBody(response);
		throw tooLarge();
	}
	return readBody(response, maxBytes, signal, tooLarge);
}
