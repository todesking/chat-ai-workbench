import {
	createServer,
	type IncomingMessage,
	type Server,
	type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { TITLE_REQUEST } from "@caw/core/testing";

export type LlmRequestKind = "reply" | "title";

export type LlmRequest = {
	kind: LlmRequestKind;
	path: string;
	body: Record<string, unknown>;
	// The text of the last user message.
	lastUserText: string | undefined;
};

// A tool call of a reply; `id` defaults to a new unique id.
export type FakeToolCall = {
	id?: string;
	name: string;
	arguments: Record<string, unknown>;
};

export type FakeResponse =
	| { kind: "text"; text: string }
	| { kind: "tool-calls"; calls: FakeToolCall[]; reasoning?: string }
	| { kind: "error"; status: number; message: string; code?: string }
	| { kind: "stream"; stream: ReplyStream };

// The token usage reported at the end of a response.
export type FakeUsage = {
	prompt_tokens: number;
	completion_tokens: number;
	prompt_tokens_details?: { cached_tokens: number };
	completion_tokens_details?: { reasoning_tokens: number };
};

type Connection = {
	request: LlmRequest;
	res: ServerResponse;
	model: string;
	usage: FakeUsage;
};

const MODEL_FALLBACK = "fake-model";

let toolCallCount = 0;

function deferred<T>(): {
	promise: Promise<T>;
	resolve: (value: T) => void;
} {
	let resolve: (value: T) => void = () => {};
	const promise = new Promise<T>((r) => {
		resolve = r;
	});
	return { promise, resolve };
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function messageText(content: unknown): string | undefined {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return undefined;
	return content
		.map((part) =>
			isRecord(part) && typeof part.text === "string" ? part.text : "",
		)
		.join("");
}

function lastUserText(body: Record<string, unknown>): string | undefined {
	const messages = Array.isArray(body.messages) ? body.messages : [];
	for (let i = messages.length - 1; i >= 0; i--) {
		const message: unknown = messages[i];
		if (isRecord(message) && message.role === "user") {
			return messageText(message.content);
		}
	}
	return undefined;
}

function chunk(
	model: string,
	content: { choice: Record<string, unknown> } | { usage: FakeUsage },
): string {
	return `data: ${JSON.stringify({
		id: "chatcmpl-fake",
		object: "chat.completion.chunk",
		created: Math.floor(Date.now() / 1000),
		model,
		...("choice" in content
			? { choices: [{ index: 0, ...content.choice }] }
			: { choices: [], usage: withTotal(content.usage) }),
	})}\n\n`;
}

function withTotal(usage: FakeUsage) {
	return {
		...usage,
		total_tokens: usage.prompt_tokens + usage.completion_tokens,
	};
}

// A reply whose chunks the test sends by hand. Calls made before the
// request arrives are applied when it does.
export class ReplyStream {
	readonly #connection = deferred<Connection>();
	#finished = false;
	#toolCalls = 0;

	// Resolves with the request this stream answers.
	get request(): Promise<LlmRequest> {
		return this.#connection.promise.then((c) => c.request);
	}

	attach(connection: Connection): void {
		const { res, model } = connection;
		res.writeHead(200, {
			"content-type": "text/event-stream",
			"cache-control": "no-cache",
		});
		res.write(
			chunk(model, {
				choice: {
					delta: { role: "assistant", content: "" },
					finish_reason: null,
				},
			}),
		);
		this.#connection.resolve(connection);
	}

	async send(text: string): Promise<void> {
		await this.#write({ content: text });
	}

	async #write(delta: Record<string, unknown>): Promise<void> {
		const { res, model } = await this.#connection.promise;
		if (this.#finished || res.writableEnded) return;
		res.write(chunk(model, { choice: { delta, finish_reason: null } }));
	}

	// Sends reasoning text (`reasoning_content`).
	async reasoning(text: string): Promise<void> {
		await this.#write({ reasoning_content: text });
	}

	// Sends a whole tool call; finish the step with `finish("tool_calls")`.
	async toolCall(call: FakeToolCall): Promise<void> {
		toolCallCount++;
		await this.#write({
			tool_calls: [
				{
					index: this.#toolCalls++,
					id: call.id ?? `call_fake_${toolCallCount}`,
					type: "function",
					function: {
						name: call.name,
						arguments: JSON.stringify(call.arguments),
					},
				},
			],
		});
	}

	async finish(finishReason = "stop"): Promise<void> {
		const { res, model, usage } = await this.#connection.promise;
		if (this.#finished || res.writableEnded) return;
		this.#finished = true;
		res.write(
			chunk(model, { choice: { delta: {}, finish_reason: finishReason } }),
		);
		res.write(chunk(model, { usage }));
		res.end("data: [DONE]\n\n");
	}

	// Ends the response without a finish chunk (a dropped connection).
	async abort(): Promise<void> {
		const { res } = await this.#connection.promise;
		this.#finished = true;
		res.destroy();
	}
}

export type FakeLlmOptions = {
	defaultReply?: string;
	defaultTitle?: string;
};

// An OpenAI-compatible server (`/v1/chat/completions`, `/v1/models`) whose
// answers the test controls. Replies and title requests are told apart by
// the title generation's final user message and answered from separate
// queues, falling back to `defaultReply` / `defaultTitle`.
export class FakeLlm {
	readonly requests: LlmRequest[] = [];
	models: string[] = [MODEL_FALLBACK];
	// When set, `/v1/models` answers with this HTTP error.
	modelsError: { status: number; message: string } | undefined;
	// When set, chat requests with another API key are answered with 401.
	apiKey: string | undefined;
	defaultReply: string;
	defaultTitle: string;
	// The usage reported for a request, 1 token in and out unless changed.
	usage: (request: LlmRequest) => FakeUsage = () => ({
		prompt_tokens: 1,
		completion_tokens: 1,
	});
	readonly #queues: Record<LlmRequestKind, FakeResponse[]> = {
		reply: [],
		title: [],
	};
	readonly #server: Server;
	readonly #streams = new Set<ServerResponse>();

	private constructor(server: Server, options: FakeLlmOptions) {
		this.#server = server;
		this.defaultReply = options.defaultReply ?? "Fake reply";
		this.defaultTitle = options.defaultTitle ?? "Fake title";
	}

	static async start(options: FakeLlmOptions = {}): Promise<FakeLlm> {
		const server = createServer();
		const llm = new FakeLlm(server, options);
		server.on("request", (req, res) => {
			llm.#handle(req, res).catch((error: unknown) => {
				if (!res.headersSent) res.writeHead(500);
				res.end(String(error));
			});
		});
		await new Promise<void>((resolve, reject) => {
			server.once("error", reject);
			server.listen(0, "127.0.0.1", () => resolve());
		});
		return llm;
	}

	// The base URL for an openai-compatible provider.
	get url(): string {
		const address = this.#server.address();
		if (address === null || typeof address === "string") {
			throw new Error("The fake LLM is not listening");
		}
		return `http://127.0.0.1:${(address satisfies AddressInfo).port}/v1`;
	}

	enqueue(kind: LlmRequestKind, response: FakeResponse): void {
		this.#queues[kind].push(response);
	}

	// Answers the next reply request at once with the whole text.
	reply(text: string): void {
		this.enqueue("reply", { kind: "text", text });
	}

	// Answers the next reply request with an HTTP error. 429 and 5xx are
	// retried by the server with backoff, so use 4xx for an immediate failure
	// (429 with the `code` "insufficient_quota" is not retried either).
	replyError(status: number, message: string, code?: string): void {
		this.enqueue("reply", { kind: "error", status, message, code });
	}

	// Answers the next reply request at once with tool calls (after
	// `reasoning` when given), ending the step with finish reason
	// `tool_calls`.
	replyToolCalls(
		calls: FakeToolCall[],
		{ reasoning }: { reasoning?: string } = {},
	): void {
		this.enqueue("reply", {
			kind: "tool-calls",
			calls,
			...(reasoning === undefined ? {} : { reasoning }),
		});
	}

	// Holds the next reply request open; the test sends its chunks.
	replyStream(): ReplyStream {
		const stream = new ReplyStream();
		this.enqueue("reply", { kind: "stream", stream });
		return stream;
	}

	title(text: string): void {
		this.enqueue("title", { kind: "text", text });
	}

	titleError(status: number, message: string): void {
		this.enqueue("title", { kind: "error", status, message });
	}

	// Holds the next title request open; the test sends its chunks.
	titleStream(): ReplyStream {
		const stream = new ReplyStream();
		this.enqueue("title", { kind: "stream", stream });
		return stream;
	}

	requestsOf(kind: LlmRequestKind): LlmRequest[] {
		return this.requests.filter((r) => r.kind === kind);
	}

	async close(): Promise<void> {
		for (const res of this.#streams) res.destroy();
		await new Promise<void>((resolve) => {
			this.#server.close(() => resolve());
			this.#server.closeAllConnections();
		});
	}

	async #handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
		const path = new URL(req.url ?? "/", "http://localhost").pathname;
		if (req.method === "GET" && path === "/v1/models") {
			if (this.modelsError !== undefined) {
				sendJson(res, this.modelsError.status, {
					error: { message: this.modelsError.message, type: "fake_error" },
				});
				return;
			}
			sendJson(res, 200, {
				object: "list",
				data: this.models.map((id) => ({
					id,
					object: "model",
					created: 0,
					owned_by: "fake",
				})),
			});
			return;
		}
		if (req.method !== "POST" || path !== "/v1/chat/completions") {
			sendJson(res, 404, { error: { message: `Not found: ${path}` } });
			return;
		}
		const chunks: Buffer[] = [];
		for await (const data of req) chunks.push(Buffer.from(data));
		const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
		const body = isRecord(parsed) ? parsed : {};
		const userText = lastUserText(body);
		const request: LlmRequest = {
			kind: userText === TITLE_REQUEST ? "title" : "reply",
			path,
			body,
			lastUserText: userText,
		};
		this.requests.push(request);
		if (
			this.apiKey !== undefined &&
			req.headers.authorization !== `Bearer ${this.apiKey}`
		) {
			sendJson(res, 401, {
				error: { message: "Expired API key", type: "fake_error" },
			});
			return;
		}
		const model = typeof body.model === "string" ? body.model : MODEL_FALLBACK;
		const response = this.#queues[request.kind].shift() ?? {
			kind: "text",
			text: request.kind === "title" ? this.defaultTitle : this.defaultReply,
		};
		const usage = this.usage(request);
		switch (response.kind) {
			case "error":
				sendJson(res, response.status, {
					error: {
						message: response.message,
						type: "fake_error",
						code: response.code,
					},
				});
				return;
			case "text": {
				const stream = new ReplyStream();
				this.#track(res);
				stream.attach({ request, res, model, usage });
				await stream.send(response.text);
				await stream.finish();
				return;
			}
			case "tool-calls": {
				const stream = new ReplyStream();
				this.#track(res);
				stream.attach({ request, res, model, usage });
				if (response.reasoning !== undefined) {
					await stream.reasoning(response.reasoning);
				}
				for (const call of response.calls) await stream.toolCall(call);
				await stream.finish("tool_calls");
				return;
			}
			case "stream":
				this.#track(res);
				response.stream.attach({ request, res, model, usage });
				return;
		}
	}

	#track(res: ServerResponse): void {
		this.#streams.add(res);
		res.on("close", () => this.#streams.delete(res));
	}
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
	res.writeHead(status, { "content-type": "application/json" });
	res.end(JSON.stringify(body));
}
