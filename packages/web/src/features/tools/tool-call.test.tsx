import { citeMarker } from "@caw/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mockApi } from "../../test-utils.tsx";
import { ToolCall } from "./tool-call.tsx";
import type { ToolCallPart, ToolResultPart } from "./tool-parts.ts";

const call: ToolCallPart = {
	type: "tool-call",
	toolCallId: "c1",
	toolName: "web_fetch",
	input: { url: "https://example.com/a" },
};

function result(output: Record<string, unknown>): ToolResultPart {
	return {
		type: "tool-result",
		toolCallId: "c1",
		toolName: "web_fetch",
		isError: false,
		output: { finalUrl: "https://example.com/a", title: "A", ...output },
	};
}

function renderCall(part: ToolResultPart) {
	render(
		<QueryClientProvider client={new QueryClient()}>
			<ToolCall call={call} result={part} generating={false} />
		</QueryClientProvider>,
	);
}

describe("ToolCall", () => {
	it("shows Cached with the fetch time for a cached result", () => {
		renderCall(result({ cached: true, fetchedAt: "2026-11-29T00:00:00.000Z" }));
		expect(screen.getByText("Cached")).toHaveAttribute(
			"title",
			"Used a cached result from 2026-11-29T00:00:00.000Z",
		);
	});

	it("marks a call the app made", () => {
		render(
			<QueryClientProvider client={new QueryClient()}>
				<ToolCall
					call={{ ...call, origin: "app" }}
					result={result({})}
					generating={false}
				/>
			</QueryClientProvider>,
		);
		expect(screen.getByText("Auto-fetched")).toBeInTheDocument();
	});

	it("does not mark a call the model made", () => {
		renderCall(result({}));
		expect(screen.queryByText("Auto-fetched")).toBeNull();
	});

	it("does not show Cached for a fresh result", () => {
		renderCall(result({ cached: false }));
		expect(screen.queryByText("Cached")).toBeNull();
	});

	it("marks a page fetched through Kagi Extract with the direct failure", () => {
		renderCall(
			result({
				finalUrl: "https://example.com/a",
				title: null,
				status: null,
				source: "kagi_extract",
				fallbackFrom: {
					error: "http_error",
					message: "HTTP status 403",
					status: 403,
				},
				cached: false,
			}),
		);
		expect(screen.getByText("Kagi Extract")).toHaveAttribute(
			"title",
			"Direct fetch failed (http_error, 403); fetched through Kagi Extract",
		);
	});

	it("does not mark a page fetched directly", () => {
		renderCall(result({ source: "direct" }));
		expect(screen.queryByText("Kagi Extract")).toBeNull();
	});

	it("shows the query, result count and Cached of a Kagi search", () => {
		render(
			<QueryClientProvider client={new QueryClient()}>
				<ToolCall
					call={{
						type: "tool-call",
						toolCallId: "s1",
						toolName: "kagi_search",
						input: { query: "typescript" },
					}}
					result={{
						type: "tool-result",
						toolCallId: "s1",
						toolName: "kagi_search",
						isError: false,
						output: { query: "typescript", results: 3, cached: true },
					}}
					generating={false}
				/>
			</QueryClientProvider>,
		);
		expect(screen.getByText("Search: typescript")).toBeInTheDocument();
		expect(screen.getByText("3 results")).toBeInTheDocument();
		expect(screen.getByText("Cached")).toHaveAttribute(
			"title",
			"Used a cached result",
		);
	});
});

describe("ToolCall of a search the provider ran", () => {
	const search: ToolCallPart = {
		type: "tool-call",
		toolCallId: "ws_1",
		toolName: "web_search",
		input: {},
		providerExecuted: true,
	};
	const found = (
		output: ToolResultPart["output"],
		isError = false,
	): ToolResultPart => ({
		type: "tool-result",
		toolCallId: "ws_1",
		toolName: "web_search",
		isError,
		output,
		providerExecuted: true,
	});
	const view = (part: ToolResultPart | undefined, generating: boolean) => (
		<QueryClientProvider client={new QueryClient()}>
			<ToolCall call={search} result={part} generating={generating} />
		</QueryClientProvider>
	);
	const row = () => screen.getByRole("button", { name: /^web_search/ });

	it("tells that it is searching until the result arrives", () => {
		const { rerender } = render(view(undefined, true));
		expect(row()).toHaveTextContent(/^web_searchSearching the webRunning$/);
		rerender(
			view(
				found({
					action: { type: "search", queries: ["node.js"] },
					sources: [{ type: "url", url: "https://example.com/" }],
				}),
				true,
			),
		);
		expect(row()).toHaveTextContent(/^web_searchSearch: node.js1 resultDone$/);
	});

	it("does not look busy when the reply ended without the result", () => {
		render(view(undefined, false));
		expect(row()).toHaveTextContent(/^web_searchAborted$/);
	});

	it("shows a failed search with its name and its output", async () => {
		render(view(found({ status: "failed" }, true), false));
		expect(row()).toHaveTextContent(/^web_searchError$/);
		await userEvent.click(row());
		expect(
			within(screen.getByRole("region", { name: "Output" })).getByRole("row", {
				name: "status failed",
			}),
		).toBeInTheDocument();
		expect(screen.queryByText("Search results")).toBeNull();
	});

	it("lists the URLs found, linking only to web pages", async () => {
		const urls = [
			"https://example.com/a",
			"http://example.com/b",
			"javascript:alert(1)",
			"data:text/html,hi",
		];
		render(
			view(
				found({
					action: { type: "search", queries: ["node.js"] },
					sources: urls.map((url) => ({ type: "url", url })),
				}),
				false,
			),
		);
		await userEvent.click(row());
		expect(
			screen.getByRole("heading", { name: "Search results" }),
		).toBeInTheDocument();
		// The first list; the output has one too.
		const [sources] = screen.getAllByRole("list");
		if (sources === undefined) throw new Error("No list");
		const list = within(sources);
		expect(
			list.getAllByRole("listitem").map((item) => item.textContent),
		).toEqual(urls);
		const links = list.getAllByRole("link");
		expect(links.map((link) => link.getAttribute("href"))).toEqual(
			urls.slice(0, 2),
		);
		for (const link of links) {
			expect(link).toHaveAttribute("target", "_blank");
			expect(link).toHaveAttribute("rel", "noreferrer");
		}
		expect(
			screen.getByText(
				"Run by the provider. The text it read is not recorded.",
			),
		).toBeInTheDocument();
		expect(screen.getByRole("region", { name: "Input" })).toBeInTheDocument();
		const output = within(screen.getByRole("region", { name: "Output" }));
		expect(
			output.getByRole("rowheader", { name: "queries" }),
		).toBeInTheDocument();
		expect(output.getByRole("listitem")).toHaveTextContent(/^node\.js$/);
		expect(output.getAllByRole("link")).toHaveLength(2);
	});

	it("does not say so of a call the app ran", async () => {
		renderCall(result({}));
		await userEvent.click(screen.getByRole("button", { name: /web_fetch/ }));
		expect(screen.getByRole("region", { name: "Input" })).toBeInTheDocument();
		expect(screen.queryByText(/^Run by the provider/)).toBeNull();
	});
});

describe("ToolCall body", () => {
	const hash = "b".repeat(64);

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	// Expands a call whose body has the given media type and text.
	async function openBody(
		mediaType: string,
		text: string,
		sources?: ToolResultPart["sources"],
	) {
		mockApi([
			[
				"GET",
				/^\/api\/blobs\/(\w+)$/,
				() => new Response(text, { headers: { "Content-Type": mediaType } }),
			],
		]);
		renderCall({
			...result({}),
			body: { blobHash: hash, mediaType },
			...(sources === undefined ? {} : { sources }),
		});
		await userEvent.click(screen.getByRole("button", { name: /web_fetch/ }));
		// The region is rendered once the body has loaded (Markdown is rendered
		// by a lazy component, so wait for its content).
		return await screen.findByRole("region", { name: "Body" });
	}

	it("renders a Markdown body as Markdown", async () => {
		const body = await openBody(
			"text/markdown; charset=utf-8",
			"## Results\n\n1. [TypeScript](https://www.typescriptlang.org/)\n   A typed language",
		);
		expect(
			await within(body).findByRole("heading", { level: 2, name: "Results" }),
		).toBeInTheDocument();
		const link = within(body).getByRole("link", { name: "TypeScript" });
		expect(link).toHaveAttribute("href", "https://www.typescriptlang.org/");
		expect(link).toHaveAttribute("target", "_blank");
		expect(body.querySelector("pre")).toBeNull();
	});

	it("shows escaped brackets in a Markdown body as brackets", async () => {
		const body = await openBody(
			"text/markdown",
			"A claim \\[citation needed\\] here",
		);
		expect(
			await within(body).findByText("A claim [citation needed] here"),
		).toBeInTheDocument();
		expect(body.querySelector(".katex")).toBeNull();
	});

	it("does not load the images of a Markdown body", async () => {
		const body = await openBody(
			"text/markdown",
			"Before ![A diagram](https://example.com/diagram.png) after",
		);
		expect(
			await within(body).findByRole("link", { name: "A diagram" }),
		).toHaveAttribute("href", "https://example.com/diagram.png");
		expect(body.querySelector("img")).toBeNull();
	});

	it.each([
		["text/plain; charset=utf-8", "# Not a heading\n[x](https://example.com)"],
		["application/json; charset=utf-8", '{"title": "# A"}'],
	])("shows a %s body as plain text", async (mediaType, text) => {
		const body = await openBody(mediaType, text);
		const pre = body.querySelector("pre");
		expect(pre).not.toBeNull();
		expect(pre?.textContent).toBe(text);
		expect(within(body).queryByRole("heading")).toBeNull();
		expect(within(body).queryByRole("link")).toBeNull();
	});

	const markerLine = `Citation Marker: ${citeMarker(["turn0url0"])}`;

	it("names the source of a citation marker in a Markdown body", async () => {
		const body = await openBody("text/markdown", `${markerLine}\n\nText`, [
			{ sourceId: "turn0url0", url: "https://example.com/a", title: "Fares" },
		]);
		const chip = await within(body).findByRole("button", {
			name: "Citation: example.com",
		});
		await userEvent.click(chip);
		const sources = await screen.findByRole("list", { name: "Sources" });
		expect(
			within(sources).getByRole("link", { name: "Fares" }),
		).toHaveAttribute("href", "https://example.com/a");
		expect(sources).not.toHaveTextContent("Source not found");
	});

	it("shows the ID of the source of a citation marker in a plain text body", async () => {
		const body = await openBody("text/plain", `${markerLine}\n\n# Text`, [
			{ sourceId: "turn0url0", url: "https://example.com/a" },
		]);
		expect(body.querySelector("pre")?.textContent).toBe(
			"Citation Marker: turn0url0\n\n# Text",
		);
	});
});
