import {
	createServer,
	type IncomingMessage,
	type Server,
	type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { SITE_HOST } from "./tool-fetch.ts";

type SitePage = { body: string; contentType: string };

// A web site in the test process for tools to fetch. Pages are registered
// by path; other paths answer 404. Every request's path is recorded.
export class TestSite {
	readonly requests: string[] = [];
	readonly #pages = new Map<string, SitePage>();
	readonly #holds = new Map<string, Promise<void>>();
	readonly #server: Server;

	private constructor(server: Server) {
		this.#server = server;
	}

	static async start(): Promise<TestSite> {
		const server = createServer();
		const site = new TestSite(server);
		server.on("request", (req, res) => {
			site.#handle(req, res).catch((error: unknown) => {
				if (!res.headersSent) res.writeHead(500);
				res.end(String(error));
			});
		});
		await new Promise<void>((resolve, reject) => {
			server.once("error", reject);
			server.listen(0, "127.0.0.1", () => resolve());
		});
		return site;
	}

	get port(): number {
		const address = this.#server.address();
		if (address === null || typeof address === "string") {
			throw new Error("The test site is not listening");
		}
		return (address satisfies AddressInfo).port;
	}

	// The URL of `path` for tools (through `SITE_HOST`).
	url(path: string): string {
		return `http://${SITE_HOST}:${this.port}${path}`;
	}

	// The URL of `path` for the browser.
	directUrl(path: string): string {
		return `http://127.0.0.1:${this.port}${path}`;
	}

	page(
		path: string,
		body: string,
		contentType = "text/html; charset=utf-8",
	): void {
		this.#pages.set(path, { body, contentType });
	}

	// Holds the responses to `path` until the returned function is called.
	hold(path: string): () => void {
		let release: () => void = () => {};
		this.#holds.set(
			path,
			new Promise<void>((resolve) => {
				release = resolve;
			}),
		);
		return () => {
			this.#holds.delete(path);
			release();
		};
	}

	requestsTo(path: string): number {
		return this.requests.filter((p) => p === path).length;
	}

	async close(): Promise<void> {
		await new Promise<void>((resolve) => {
			this.#server.close(() => resolve());
			this.#server.closeAllConnections();
		});
	}

	async #handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
		const path = new URL(req.url ?? "/", "http://localhost").pathname;
		this.requests.push(path);
		await this.#holds.get(path);
		const page = this.#pages.get(path);
		if (page === undefined) {
			res.writeHead(404, { "content-type": "text/plain" });
			res.end("Not found");
			return;
		}
		res.writeHead(200, { "content-type": page.contentType });
		res.end(page.body);
	}
}
