import type { GenerationSettings } from "@caw/shared";
import { streamLlm } from "./adapter.ts";
import type {
	FetchFunction,
	LlmAdapterOptions,
	LlmEvent,
	LlmMessage,
	LlmRequest,
	LlmStream,
	ResolvedProvider,
} from "./types.ts";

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

export const anthropic: ResolvedProvider = {
	type: "anthropic",
	apiKey: "sk-ant",
};
export const openai: ResolvedProvider = { type: "openai", apiKey: "sk-openai" };
export const chatgpt: ResolvedProvider = {
	type: "chatgpt",
	baseURL: "https://api.openai.com/v1",
	apiKey: "chatgpt-access-token",
};

export const userHi: LlmMessage[] = [
	{ role: "user", content: [{ type: "text", text: "Hi" }] },
];

export async function collect(
	stream: LlmStream,
	onEvent?: (event: LlmEvent) => void | Promise<void>,
): Promise<LlmEvent[]> {
	const events: LlmEvent[] = [];
	for await (const event of stream) {
		events.push(event);
		await onEvent?.(event);
	}
	return events;
}

export type StartOptions = LlmAdapterOptions &
	Pick<LlmRequest, "tools" | "toolChoice" | "loadBlob"> & {
		signal?: AbortSignal;
		messages?: LlmMessage[];
	};

export function start(
	provider: ResolvedProvider,
	settings: Partial<GenerationSettings>,
	responses: MockResponse[],
	{
		signal,
		messages = userHi,
		tools,
		toolChoice,
		loadBlob,
		...options
	}: StartOptions = {},
) {
	const mock = mockFetch(responses);
	let clock = 1_000_000;
	const stream = streamLlm(
		{
			provider,
			settings: {
				provider: "p",
				model: "m",
				...settings,
				params: { maxOutputTokens: 1024, ...settings.params },
			},
			messages,
			...(signal === undefined ? {} : { signal }),
			...(tools === undefined ? {} : { tools }),
			...(toolChoice === undefined ? {} : { toolChoice }),
			...(loadBlob === undefined ? {} : { loadBlob }),
		},
		{
			fetch: mock.fetch,
			now: () => clock++,
			random: () => 0.5,
			...options,
		},
	);
	return { stream, calls: mock.calls };
}

export function bodyOf(
	calls: { body: string | undefined }[],
	index = 0,
): unknown {
	const body = calls[index]?.body;
	return body === undefined ? undefined : JSON.parse(body);
}

export const webFetch = {
	name: "web_fetch",
	description: "Fetches a web page.",
	inputSchema: {
		type: "object",
		properties: { url: { type: "string" } },
		required: ["url"],
		additionalProperties: false,
	},
};

export const bodyHash = "b".repeat(64);
export const rawHash = "c".repeat(64);

export const toolConversation: LlmMessage[] = [
	{ role: "user", content: [{ type: "text", text: "Summarize it" }] },
	{
		role: "assistant",
		content: [
			{ type: "text", text: "Fetching." },
			{
				type: "tool-call",
				toolCallId: "call_1",
				toolName: "web_fetch",
				input: { url: "https://example.com" },
				providerMetadata: { openai: { itemId: "fc_1" } },
			},
			{
				type: "tool-result",
				toolCallId: "call_1",
				toolName: "web_fetch",
				isError: false,
				output: { title: "Example" },
				body: { blobHash: bodyHash, mediaType: "text/markdown" },
				raw: { blobHash: rawHash, mediaType: "text/html" },
			},
			{ type: "text", text: "Done." },
		],
	},
	{ role: "user", content: [{ type: "text", text: "Again" }] },
];

export function loadBlobs(): {
	loadBlob: (hash: string) => Uint8Array;
	loaded: string[];
} {
	const loaded: string[] = [];
	const blobs = new Map([
		[bodyHash, "# Example body"],
		[rawHash, "<html>raw page</html>"],
	]);
	return {
		loaded,
		loadBlob: (hash) => {
			loaded.push(hash);
			return new TextEncoder().encode(blobs.get(hash) ?? "");
		},
	};
}
