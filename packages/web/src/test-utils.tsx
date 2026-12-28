import { QueryClientProvider } from "@tanstack/react-query";
import {
	createMemoryHistory,
	createRootRoute,
	createRouter,
	RouterContextProvider,
	RouterProvider,
} from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type ReactNode, useState } from "react";
import { expect, vi } from "vitest";
import { subscribeAppEvents } from "./api/app-event-stream.ts";
import { createQueryClient } from "./api/query-client.ts";
import { createAppRouter } from "./app/router.tsx";
import { UnsavedChangesProvider } from "./components/common/unsaved-changes.tsx";

export type ApiRequest = {
	method: string;
	path: string;
	url: URL;
	body: unknown;
	params: string[];
};

type Handler = (request: ApiRequest) => unknown;

export type ApiRoute = [method: string, path: RegExp, handler: Handler];

// A JSON response with a status other than 200.
export class Reply {
	readonly status: number;
	readonly body: unknown;
	constructor(status: number, body: unknown) {
		this.status = status;
		this.body = body;
	}
}

const DEFAULT_ROUTES: ApiRoute[] = [
	["GET", /^\/api\/health$/, () => ({ status: "ok" })],
	["GET", /^\/api\/conversations$/, () => ({ items: [], nextCursor: null })],
	[
		"GET",
		/^\/api\/config\/app$/,
		() => ({
			defaultPresetId: null,
			titleGeneration: null,
			ui: { submitKey: "mod+enter" },
		}),
	],
	[
		"GET",
		/^\/api\/config\/status$/,
		() => ({ configPath: "/data/config.json", error: null }),
	],
	["GET", /^\/api\/tools$/, () => []],
	["GET", /^\/api\/projects$/, () => ({ items: [] })],
];

async function jsonBody(request: Request): Promise<unknown> {
	const text = await request.text();
	return text === "" ? undefined : JSON.parse(text);
}

const SEEN_PATH = /^\/api\/conversations\/([^/]+)\/seen$/;

// Stubs fetch with handlers matched against the method and path; later routes
// take precedence over earlier ones and over the defaults. Request bodies are
// given parsed from JSON, or as the FormData sent. A handler's value
// is sent as JSON, except for a Response, which is sent as is. The
// conversation page's POST /seen requests are answered with 204 unless a route
// handles them, and are then listed in `seen` (the conversation ids) instead
// of `requests`.
export function mockApi(routes: ApiRoute[] = []) {
	const all = [...routes].reverse().concat(DEFAULT_ROUTES);
	const requests: ApiRequest[] = [];
	const seen: string[] = [];
	const fetchMock = vi.fn(
		async (input: RequestInfo | URL, init?: RequestInit) => {
			// Taken as is: a Request would turn jsdom's FormData into Node's,
			// whose files have lost their names.
			const form = init?.body instanceof FormData ? init.body : undefined;
			const request =
				input instanceof Request
					? input
					: new Request(
							new URL(String(input), "http://localhost"),
							form === undefined ? init : { ...init, body: null },
						);
			const url = new URL(request.url);
			const base = {
				method: request.method,
				path: url.pathname,
				url,
				body: form ?? (await jsonBody(request)),
			};
			const handled = all.some(
				([method, pattern]) =>
					method === request.method && pattern.test(url.pathname),
			);
			const seenMatch = SEEN_PATH.exec(url.pathname);
			if (!handled && request.method === "POST" && seenMatch?.[1]) {
				seen.push(seenMatch[1]);
				return new Response(null, { status: 204 });
			}
			for (const [method, pattern, handler] of all) {
				const match = pattern.exec(url.pathname);
				if (method !== request.method || match === null) continue;
				const apiRequest = { ...base, params: match.slice(1) };
				requests.push(apiRequest);
				const result = await handler(apiRequest);
				// undefined stands for 204 No Content.
				if (result === undefined) return new Response(null, { status: 204 });
				if (result instanceof Response) return result;
				if (result instanceof Reply) {
					return Response.json(result.body, { status: result.status });
				}
				return Response.json(result, {
					status: request.method === "POST" ? 201 : 200,
				});
			}
			requests.push({ ...base, params: [] });
			return Response.json(
				{
					error: { code: "not_found", message: `No mock for ${url.pathname}` },
				},
				{ status: 404 },
			);
		},
	);
	vi.stubGlobal("fetch", fetchMock);
	return { fetch: fetchMock, requests, seen };
}

export async function renderApp(path: string) {
	const queryClient = createQueryClient();
	const router = createAppRouter(queryClient, {
		history: createMemoryHistory({ initialEntries: [path] }),
	});
	const result = render(
		<QueryClientProvider client={queryClient}>
			<RouterProvider router={router} />
		</QueryClientProvider>,
	);
	await router.load();
	return { ...result, router, queryClient };
}

// What a dialog with a form needs around it when a test renders it without the
// app.
export function UnsavedChangesHarness({ children }: { children: ReactNode }) {
	const [router] = useState(() =>
		createRouter({
			history: createMemoryHistory(),
			routeTree: createRootRoute(),
		}),
	);
	return (
		<RouterContextProvider router={router}>
			<UnsavedChangesProvider>{children}</UnsavedChangesProvider>
		</RouterContextProvider>
	);
}

export const UNSAVED_QUESTION = "Discard unsaved changes?";

// Answers the question about unsaved changes, which must be shown.
export async function answerUnsaved(
	answer: "Keep editing" | "Discard changes",
) {
	const question = screen.getByRole("dialog", { name: UNSAVED_QUESTION });
	await userEvent.click(within(question).getByRole("button", { name: answer }));
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: UNSAVED_QUESTION })).toBeNull(),
	);
}

// The application's event stream as the app last subscribed to it (it is
// mocked in test-setup.ts and never opens on its own).
export function appEvents() {
	const { calls, results } = vi.mocked(subscribeAppEvents).mock;
	const handlers = calls.at(-1)?.[0];
	const result = results.at(-1);
	if (handlers === undefined || result?.type !== "return") {
		throw new Error("not subscribed to the application's events");
	}
	return { ...handlers, unsubscribe: result.value };
}

// A promise to hold a mocked response with until `resolve` is called.
export function deferred() {
	let resolve = () => {};
	const promise = new Promise<void>((r) => {
		resolve = r;
	});
	return { promise, resolve };
}

// Opens a model combobox, searches for `name` and picks it: the listed model
// with that id, or else "Use "name"".
export async function chooseModel(field: HTMLElement, name: string) {
	await userEvent.click(field);
	await userEvent.type(
		await screen.findByRole("combobox", { name: "Search models" }),
		name,
	);
	const list = within(screen.getByRole("listbox"));
	await userEvent.click(
		list.queryByRole("option", { name }) ??
			list.getByRole("option", { name: `Use "${name}"` }),
	);
}

// Points at an icon button and away again, checking that a tooltip, and not the
// browser's own, tells its name.
export async function expectNameInTooltip(button: HTMLElement, name: string) {
	expect(button).toHaveAccessibleName(name);
	expect(button).not.toHaveAttribute("title");
	await userEvent.hover(button);
	expect(await screen.findByRole("tooltip")).toHaveTextContent(name);
	await userEvent.unhover(button);
	await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
}

// The label and the variant of each item of the open menu.
export async function menuItemVariants() {
	return (await screen.findAllByRole("menuitem")).map((item) => [
		item.textContent,
		item.getAttribute("data-variant"),
	]);
}

// Waits for `message` in the look that every dialog gives to its failure.
export async function expectSubmitError(
	dialog: Pick<typeof screen, "findByRole">,
	message: string,
) {
	const alert = await dialog.findByRole("alert");
	expect(alert).toHaveTextContent(message);
	expect(alert).toHaveClass("text-sm", "text-destructive");
}

// The title and the description of each toast on the page.
export function shownToasts() {
	return [...document.querySelectorAll("[data-sonner-toast]")].map((toast) =>
		["title", "description"].map(
			(part) => toast.querySelector(`[data-${part}]`)?.textContent,
		),
	);
}
