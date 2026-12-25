import type { FetchFunction } from "./types.ts";

export type SseEvent = { event?: string; data: unknown };

export function sseChunks(events: SseEvent[]): string[] {
	return events.map(
		({ event, data }) =>
			`${event === undefined ? "" : `event: ${event}\n`}data: ${
				typeof data === "string" ? data : JSON.stringify(data)
			}\n\n`,
	);
}

export type MockResponse =
	| {
			kind: "stream";
			chunks: string[];
			status?: number;
			error?: Error;
			// Replaces the default `content-type: text/event-stream`.
			headers?: Record<string, string>;
	  }
	| {
			kind: "body";
			status: number;
			body: string;
			headers?: Record<string, string>;
	  }
	| { kind: "network-error"; error: Error };

export type RecordedCall = {
	url: string;
	body: string | undefined;
	headers: Record<string, string>;
};

// A fetch that replays canned responses in order and records each request.
export function mockFetch(responses: MockResponse[]): {
	fetch: FetchFunction;
	calls: RecordedCall[];
} {
	const calls: RecordedCall[] = [];
	const fetch: FetchFunction = async (input, init) => {
		const url =
			typeof input === "string"
				? input
				: input instanceof URL
					? input.href
					: input.url;
		calls.push({
			url,
			body: typeof init?.body === "string" ? init.body : undefined,
			headers: Object.fromEntries(new Headers(init?.headers).entries()),
		});
		const response = responses.shift();
		if (response === undefined) throw new Error(`Unexpected request: ${url}`);
		switch (response.kind) {
			case "network-error":
				throw response.error;
			case "body":
				return new Response(response.body, {
					status: response.status,
					headers: {
						"content-type": "application/json",
						...response.headers,
					},
				});
			case "stream": {
				const encoder = new TextEncoder();
				const chunks = [...response.chunks];
				const error = response.error;
				const body = new ReadableStream<Uint8Array>({
					pull(controller) {
						const chunk = chunks.shift();
						if (chunk !== undefined) {
							controller.enqueue(encoder.encode(chunk));
						} else if (error !== undefined) {
							controller.error(error);
						} else {
							controller.close();
						}
					},
				});
				return new Response(body, {
					status: response.status ?? 200,
					headers: response.headers ?? {
						"content-type": "text/event-stream",
					},
				});
			}
		}
	};
	return { fetch, calls };
}
