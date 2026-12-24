import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LlmCall } from "../../api/types.ts";
import { llmCall } from "../../test-fixtures.ts";
import { mockApi, Reply, renderApp } from "../../test-utils.tsx";
import { RUNNING_REFETCH_MS } from "./generation-details.ts";
import {
	chooseStep,
	contextPaths,
	field,
	openInput,
	openRaw,
	openSteps,
	overview,
	raw,
	rawPaths,
	routes,
	snapshot,
} from "./generation-test-utils.ts";

describe("generation page", () => {
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it("fetches a running generation again until it finishes", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		let current = snapshot({
			status: "running",
			usage: null,
			finishReason: null,
			finishedAt: null,
			llmCalls: [
				llmCall({
					finishedAt: null,
					attempts: [{ startedAt: 1000 }],
					finishReason: null,
					outputEnd: null,
				}),
			],
		});
		const api = mockApi(routes(() => current));
		const loads = () =>
			api.requests.filter((r) => r.path === "/api/generations/g1").length;
		await renderApp("/generations/g1");
		const panel = await overview();
		const fields = panel.getByText("Status", { selector: "dt" }).closest("dl");
		if (!(fields instanceof HTMLElement)) throw new Error("no fields");
		expect(field(fields, "Status")).toBe("running");
		expect(field(fields, "Duration")).toBe("running");
		expect(loads()).toBe(1);

		await vi.advanceTimersByTimeAsync(RUNNING_REFETCH_MS);
		await waitFor(() => expect(loads()).toBe(2));

		current = snapshot();
		await vi.advanceTimersByTimeAsync(RUNNING_REFETCH_MS);
		await waitFor(() => expect(loads()).toBe(3));
		await waitFor(() => expect(field(fields, "Status")).toBe("complete"));
		expect(field(fields, "Duration")).toBe("1.5 s");
		expect(
			within(panel.getByRole("region", { name: "Usage" })).getByText(
				"Total tokens",
			),
		).toBeInTheDocument();

		await vi.advanceTimersByTimeAsync(RUNNING_REFETCH_MS * 3);
		expect(loads()).toBe(3);
	});

	it("adds steps to the table as a running generation is fetched again", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		const step = (startedAt: number, finished: boolean): LlmCall =>
			llmCall({
				call: startedAt / 1000 - 1,
				startedAt,
				finishedAt: finished ? startedAt + 500 : null,
				attempts: [{ startedAt }],
				finishReason: finished ? "tool-calls" : null,
				outputEnd: finished ? 1 : null,
			});
		const running = (llmCalls: LlmCall[]) =>
			snapshot({
				status: "running",
				usage: null,
				finishReason: null,
				finishedAt: null,
				llmCalls,
			});
		let current = running([step(1000, true), step(2000, false)]);
		mockApi(routes(() => current));
		await renderApp("/generations/g1");
		const panel = await overview();
		const rows = () =>
			within(panel.getByRole("table", { name: "Steps" }))
				.getAllByRole("row")
				.slice(1);
		expect(rows()).toHaveLength(2);
		expect(rows()[1]).toHaveTextContent("running");

		current = running([step(1000, true), step(2000, true), step(3000, false)]);
		await vi.advanceTimersByTimeAsync(RUNNING_REFETCH_MS);
		await waitFor(() => expect(rows()).toHaveLength(3));
		expect(rows()[1]).not.toHaveTextContent("running");
		expect(rows()[2]).toHaveTextContent("running");
	});

	it("does not poll a finished generation", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		const api = mockApi(routes(() => snapshot()));
		await renderApp("/generations/g1");
		await overview();
		await vi.advanceTimersByTimeAsync(RUNNING_REFETCH_MS * 3);
		expect(
			api.requests.filter((r) => r.path === "/api/generations/g1"),
		).toHaveLength(1);
	});

	it("fetches the raw data of the step chosen in Steps", async () => {
		const call = (n: number) =>
			llmCall({
				call: n,
				startedAt: 1000 * (n + 1),
				finishedAt: null,
				finishReason: "stop",
			});
		const api = mockApi([
			...routes(() => snapshot({ llmCalls: [call(0), call(1)] })),
			[
				"GET",
				/^\/api\/generations\/g1\/calls\/(\d+)\/raw$/,
				({ params: [n] }) =>
					raw(
						Number(n),
						[
							{
								startedAt: 1000,
								responseChunks: [{ t: 5, data: `data: call ${n}\n\n` }],
							},
						],
						JSON.stringify({ call: Number(n) }),
					),
			],
		]);
		await renderApp("/generations/g1");
		await overview();
		await openRaw();
		// The last step's.
		const body = await screen.findByRole("region", { name: "Request body" });
		expect(body.textContent).toBe(JSON.stringify({ call: 1 }, null, 2));
		expect(screen.getByRole("region", { name: "Chunk 1" }).textContent).toBe(
			"data: call 1\n\n",
		);
		expect(rawPaths(api)).toEqual(["/api/generations/g1/calls/1/raw"]);
		expect(screen.queryByRole("combobox", { name: "LLM call" })).toBeNull();

		await chooseStep("Step 1 · stop");
		await waitFor(() =>
			expect(screen.getByRole("region", { name: "Chunk 1" }).textContent).toBe(
				"data: call 0\n\n",
			),
		);
		expect(
			screen.getByRole("region", { name: "Request body" }).textContent,
		).toBe(JSON.stringify({ call: 0 }, null, 2));
		expect(rawPaths(api)).toEqual([
			"/api/generations/g1/calls/1/raw",
			"/api/generations/g1/calls/0/raw",
		]);
	});

	it("fetches the raw data only when its tab is opened", async () => {
		const api = mockApi(routes(() => snapshot()));
		await renderApp("/generations/g1");
		await overview();
		await openInput();
		expect(rawPaths(api)).toEqual([]);
		await userEvent.click(screen.getByRole("tab", { name: "Raw data" }));
		await screen.findByText("Not recorded.");
		expect(rawPaths(api)).toEqual(["/api/generations/g1/calls/0/raw"]);
	});

	it("lists the response chunks of each attempt under a heading", async () => {
		mockApi([
			...routes(() => snapshot()),
			[
				"GET",
				/^\/api\/generations\/g1\/calls\/0\/raw$/,
				() =>
					raw(0, [
						{ startedAt: 1000, responseChunks: [{ t: 2, data: "busy" }] },
						{
							startedAt: 1500,
							responseChunks: [
								{ t: 0, data: "chunk-a" },
								{ t: 4, data: "chunk-b" },
							],
						},
					]),
			],
		]);
		await renderApp("/generations/g1");
		await overview();
		await openRaw();
		expect(
			await screen.findByRole("heading", {
				name: "Attempt 1 of 2: response chunks (1)",
			}),
		).toBeInTheDocument();
		expect(
			screen.getByRole("heading", {
				name: "Attempt 2 of 2: response chunks (2)",
			}),
		).toBeInTheDocument();
		const first = screen.getByRole("list", {
			name: "Response chunks of attempt 1",
		});
		expect(within(first).getAllByRole("listitem")).toHaveLength(1);
		expect(first).toHaveTextContent("#1 · 2 ms");
		const second = screen.getByRole("list", {
			name: "Response chunks of attempt 2",
		});
		expect(within(second).getAllByRole("listitem")).toHaveLength(2);
		expect(second).toHaveTextContent("#2 · 4 ms");
		expect(
			screen.getByRole("region", { name: "Attempt 2 chunk 1" }).textContent,
		).toBe("chunk-a");
		expect(screen.queryByRole("list", { name: "Response chunks" })).toBeNull();
	});

	it("shows a running generation's first step once it appears", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		const running = (llmCalls: LlmCall[]) =>
			snapshot({
				status: "running",
				usage: null,
				finishReason: null,
				finishedAt: null,
				output: null,
				llmCalls,
			});
		let current = running([]);
		const api = mockApi(routes(() => current));
		const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
		await renderApp("/generations/g1");
		await overview();
		await openSteps(user);
		await screen.findByText("The first LLM call has not started yet.");
		expect(screen.queryByRole("tab", { name: "Raw data" })).toBeNull();
		expect(contextPaths(api)).toEqual([]);

		current = running([
			llmCall({
				finishedAt: null,
				attempts: [{ startedAt: 1000 }],
				finishReason: null,
				outputEnd: null,
			}),
		]);
		await vi.advanceTimersByTimeAsync(RUNNING_REFETCH_MS);
		expect(
			await screen.findByRole("list", { name: "Input" }),
		).toBeInTheDocument();
		expect(contextPaths(api)).toEqual(["/api/generations/g1/calls/0/context"]);
		await user.click(screen.getByRole("tab", { name: "Raw data" }));
		expect(
			await screen.findByRole("heading", { name: "Request body" }),
		).toBeInTheDocument();
		expect(rawPaths(api)).toEqual(["/api/generations/g1/calls/0/raw"]);
	});

	it("lists the response chunks without a joined view", async () => {
		mockApi([
			...routes(() => snapshot()),
			[
				"GET",
				/^\/api\/generations\/[^/]+\/calls\/\d+\/raw$/,
				() =>
					raw(0, [
						{
							startedAt: 1000,
							responseChunks: [
								{ t: 5, data: "chunk-a" },
								{ t: 9, data: "chunk-b" },
							],
						},
					]),
			],
		]);
		await renderApp("/generations/g1");
		await overview();
		await openRaw();
		const list = await screen.findByRole("list", { name: "Response chunks" });
		expect(within(list).getAllByRole("listitem")).toHaveLength(2);
		expect(list).toHaveTextContent("#1 · 5 ms");
		expect(screen.queryByRole("button", { name: "Joined" })).toBeNull();
		expect(screen.queryByRole("button", { name: "List" })).toBeNull();
	});

	it("tells when the generation does not exist", async () => {
		mockApi(
			routes(
				() =>
					new Reply(404, {
						error: { code: "not_found", message: "Generation not found" },
					}),
			),
		);
		await renderApp("/generations/missing");
		expect(
			await screen.findByText("This generation does not exist."),
		).toBeInTheDocument();
		expect(screen.queryByRole("tab")).toBeNull();
	});
});
