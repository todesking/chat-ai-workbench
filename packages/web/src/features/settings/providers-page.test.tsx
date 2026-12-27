import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatGptStatus, Provider } from "../../api/types.ts";
import {
	type ApiRoute,
	appEvents,
	deferred,
	mockApi,
	Reply,
	renderApp,
	shownToasts,
} from "../../test-utils.tsx";

const KEY = "sk-very-secret-value";

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

const AUTHORIZE_URL = "https://auth.openai.com/oauth/authorize?state=s";
const SIGNED_OUT: ChatGptStatus = {
	status: "signed-out",
	email: null,
	expiresAt: null,
};
const SIGNED_IN: ChatGptStatus = {
	status: "signed-in",
	email: "me@example.com",
	expiresAt: 9_999_999_999_999,
};

// A provider store behind the mocked API. `chatgpt` holds the sign-in state
// of chatgpt providers (signed out when missing).
function providerApi(
	initial: Provider[] = [],
	chatgpt = new Map<string, ChatGptStatus>(),
	loginTtlMs = 10 * 60_000,
	// Holds the changes of providers.
	held?: Promise<void>,
	extra: ApiRoute[] = [],
) {
	const providers = new Map<string, unknown>(initial.map((p) => [p.id, p]));
	const secrets = new Set<string>(
		initial.flatMap((p) =>
			p.apiKey !== undefined && "secret" in p.apiKey && p.apiKey.hasSecret
				? [p.apiKey.secret]
				: [],
		),
	);
	const view = (id: string, body: unknown): unknown => {
		if (!isRecord(body)) return body;
		const { apiKey } = body;
		return isRecord(apiKey) && typeof apiKey.secret === "string"
			? {
					id,
					name: null,
					...body,
					apiKey: {
						secret: apiKey.secret,
						hasSecret: secrets.has(apiKey.secret),
					},
				}
			: { id, name: null, ...body };
	};
	return mockApi([
		["GET", /^\/api\/providers$/, () => [...providers.values()]],
		[
			"PUT",
			/^\/api\/secrets\/([^/]+)$/,
			({ params }) => {
				secrets.add(params[0] ?? "");
				return undefined;
			},
		],
		[
			"DELETE",
			/^\/api\/secrets\/([^/]+)$/,
			({ params }) => {
				secrets.delete(params[0] ?? "");
				return undefined;
			},
		],
		[
			"PUT",
			/^\/api\/providers\/([^/]+)$/,
			async ({ params, body }) => {
				await held;
				const id = params[0] ?? "";
				const saved = view(id, body);
				providers.set(id, saved);
				return saved;
			},
		],
		[
			"DELETE",
			/^\/api\/providers\/([^/]+)$/,
			async ({ params }) => {
				await held;
				providers.delete(params[0] ?? "");
				return undefined;
			},
		],
		[
			"GET",
			/^\/api\/providers\/([^/]+)\/chatgpt$/,
			({ params }) => chatgpt.get(params[0] ?? "") ?? SIGNED_OUT,
		],
		[
			"POST",
			/^\/api\/providers\/([^/]+)\/chatgpt\/login$/,
			() =>
				new Reply(200, {
					authorizeUrl: AUTHORIZE_URL,
					expiresAt: Date.now() + loginTtlMs,
				}),
		],
		[
			"POST",
			/^\/api\/providers\/([^/]+)\/chatgpt\/logout$/,
			({ params }) => {
				chatgpt.delete(params[0] ?? "");
				return new Reply(200, SIGNED_OUT);
			},
		],
		[
			"GET",
			/^\/api\/providers\/([^/]+)\/models$/,
			() => ({
				models: [
					{ id: "gpt-a", manual: false },
					{ id: "gpt-b", manual: false },
				],
			}),
		],
		...extra,
	]);
}

function mutations(api: ReturnType<typeof mockApi>) {
	return api.requests
		.filter((r) => r.method !== "GET" || r.path.endsWith("/models"))
		.map((r) => ({ method: r.method, path: r.path, body: r.body }));
}

// Radix Select opens on pointer down and picks the item on pointer up.
async function chooseOption(trigger: HTMLElement, name: string) {
	await userEvent.click(trigger);
	await userEvent.click(await screen.findByRole("option", { name }));
}

async function openDialog(
	buttonName: string,
	scope: Pick<typeof screen, "findByRole"> = screen,
) {
	await userEvent.click(await scope.findByRole("button", { name: buttonName }));
	return within(await screen.findByRole("dialog"));
}

type Dialog = Awaited<ReturnType<typeof openDialog>>;

async function item(name: string) {
	return within(await screen.findByRole("listitem", { name }));
}

describe("providers page", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
		vi.useRealTimers();
		// Else the next test's page shows them.
		toast.dismiss();
	});

	it("stores a directly entered key as a secret and never shows it again", async () => {
		const api = providerApi();
		const { queryClient } = await renderApp("/settings/providers");
		expect(await screen.findByText(/No providers yet/)).toBeInTheDocument();

		const dialog = await openDialog("Add provider");
		await userEvent.type(dialog.getByLabelText("Name"), "OpenAI");
		expect(dialog.getByLabelText("ID")).toHaveValue("openai");
		expect(
			dialog.getByRole("combobox", { name: "API key source" }),
		).toHaveTextContent("Enter directly");
		const keyInput = dialog.getByLabelText("API key");
		expect(keyInput).toHaveAttribute("type", "password");
		await userEvent.type(keyInput, KEY);
		await userEvent.click(dialog.getByRole("button", { name: "Save" }));

		const openai = await item("OpenAI");
		expect(openai.getByText(/ID: openai/)).toBeInTheDocument();
		expect(
			await openai.findByText("Connected: 2 models available"),
		).toBeInTheDocument();
		expect(openai.getByText("Entered directly: Set")).toBeInTheDocument();
		expect(mutations(api)).toEqual([
			{ method: "PUT", path: "/api/secrets/openai", body: { value: KEY } },
			{
				method: "PUT",
				path: "/api/providers/openai",
				body: { name: "OpenAI", type: "openai", apiKey: { secret: "openai" } },
			},
			{ method: "GET", path: "/api/providers/openai/models", body: undefined },
		]);

		// The value is neither on the page nor in the client caches.
		expect(document.body.innerHTML).not.toContain(KEY);
		const cached = JSON.stringify([
			queryClient
				.getQueryCache()
				.getAll()
				.map((q) => q.state),
			queryClient
				.getMutationCache()
				.getAll()
				.map((m) => m.state),
		]);
		expect(cached).not.toContain(KEY);

		// Editing again shows only that a key is set and keeps it when left empty.
		const edit = await openDialog("Edit", openai);
		expect(edit.getByLabelText("ID")).toBeDisabled();
		const editKey = edit.getByLabelText("API key");
		expect(editKey).toHaveValue("");
		expect(editKey).toHaveAttribute("placeholder", "Set");
		expect(edit.getByText(/^Set\. Leave empty/)).toBeInTheDocument();
		expect(document.body.innerHTML).not.toContain(KEY);
		await userEvent.type(edit.getByLabelText("Models"), "custom-model");
		await userEvent.click(edit.getByRole("button", { name: "Save" }));
		await waitFor(() =>
			expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
		);
		expect(mutations(api).slice(3, 4)).toEqual([
			{
				method: "PUT",
				path: "/api/providers/openai",
				body: {
					name: "OpenAI",
					type: "openai",
					models: ["custom-model"],
					apiKey: { secret: "openai" },
				},
			},
		]);
	});

	it("suggests an ID from the name until the ID is typed in", async () => {
		const api = providerApi([{ id: "openai", name: "OpenAI", type: "openai" }]);
		await renderApp("/settings/providers");
		const dialog = await openDialog("Add provider");
		const id = dialog.getByLabelText("ID");
		expect(id).toHaveValue("openai-2");
		await userEvent.type(dialog.getByLabelText("Name"), "社内用");
		expect(id).toHaveValue("openai-2");
		await chooseOption(
			dialog.getByRole("combobox", { name: "Type" }),
			"Anthropic",
		);
		expect(id).toHaveValue("anthropic");
		await userEvent.clear(id);
		await userEvent.type(id, "in-house");
		await userEvent.type(dialog.getByLabelText("Name"), " Claude");
		expect(id).toHaveValue("in-house");
		await chooseOption(
			dialog.getByRole("combobox", { name: "API key source" }),
			"Environment variable",
		);
		await userEvent.type(dialog.getByLabelText("Variable name"), "KEY");
		await userEvent.click(dialog.getByRole("button", { name: "Save" }));

		const saved = await item("社内用 Claude");
		expect(saved.getByText(/ID: in-house/)).toBeInTheDocument();
		expect(
			api.requests
				.filter((r) => r.method === "PUT")
				.map((r) => [r.path, r.body]),
		).toEqual([
			[
				"/api/providers/in-house",
				{ name: "社内用 Claude", type: "anthropic", apiKey: { env: "KEY" } },
			],
		]);
	});

	it("renames a provider without changing its ID", async () => {
		const api = providerApi([
			{
				id: "work",
				name: "Work",
				type: "openai",
				apiKey: { secret: "work", hasSecret: true },
			},
			{ id: "home", name: "Home", type: "openai" },
		]);
		await renderApp("/settings/providers");
		const dialog = await openDialog("Edit", await item("Work"));
		expect(dialog.getByLabelText("ID")).toHaveValue("work");
		await userEvent.clear(dialog.getByLabelText("Name"));
		await userEvent.type(dialog.getByLabelText("Name"), "Home");
		await userEvent.click(dialog.getByRole("button", { name: "Save" }));

		// Both are now shown as "Home", so their IDs tell them apart.
		expect(await item("Home (work)")).toBeTruthy();
		expect(await item("Home (home)")).toBeTruthy();
		expect(
			api.requests
				.filter((r) => r.method === "PUT")
				.map((r) => [r.path, r.body]),
		).toEqual([
			[
				"/api/providers/work",
				{ name: "Home", type: "openai", apiKey: { secret: "work" } },
			],
		]);
	});

	it("sends an environment variable or a command as the key source", async () => {
		const api = providerApi([
			{
				id: "local",
				name: null,
				type: "openai-compatible",
				baseURL: "http://localhost:11434/v1",
			},
		]);
		await renderApp("/settings/providers");
		const local = await item("local");
		expect(local.getByText("No API key")).toBeInTheDocument();

		let dialog = await openDialog("Edit", local);
		expect(dialog.getByLabelText("ID")).toBeDisabled();
		await chooseOption(
			dialog.getByRole("combobox", { name: "API key source" }),
			"Environment variable",
		);
		await userEvent.type(dialog.getByLabelText("Variable name"), "LOCAL_KEY");
		await userEvent.click(dialog.getByRole("button", { name: "Save" }));
		expect(
			await local.findByText("Environment variable LOCAL_KEY"),
		).toBeInTheDocument();

		dialog = await openDialog("Edit", local);
		await chooseOption(
			dialog.getByRole("combobox", { name: "API key source" }),
			"Command",
		);
		await userEvent.click(dialog.getByLabelText("Command"));
		await userEvent.paste('["op", "read", "op://v/k"]');
		await userEvent.click(dialog.getByRole("button", { name: "Save" }));
		expect(
			await local.findByText("Command: op read op://v/k"),
		).toBeInTheDocument();

		const puts = api.requests
			.filter((r) => r.method === "PUT")
			.map((r) => [r.path, r.body]);
		expect(puts).toEqual([
			[
				"/api/providers/local",
				{
					type: "openai-compatible",
					baseURL: "http://localhost:11434/v1",
					apiKey: { env: "LOCAL_KEY" },
				},
			],
			[
				"/api/providers/local",
				{
					type: "openai-compatible",
					baseURL: "http://localhost:11434/v1",
					apiKey: { command: ["op", "read", "op://v/k"] },
				},
			],
		]);
	});

	it("shows the field errors and sends nothing until they are fixed", async () => {
		const api = providerApi([{ id: "taken", name: null, type: "google" }]);
		await renderApp("/settings/providers");
		const dialog = await openDialog("Add provider");
		await userEvent.clear(dialog.getByLabelText("ID"));
		await userEvent.click(dialog.getByRole("button", { name: "Save" }));
		expect(dialog.getByLabelText("ID")).toHaveAttribute("aria-invalid", "true");
		expect(dialog.getByText("Enter the API key")).toBeInTheDocument();

		await userEvent.type(dialog.getByLabelText("ID"), "taken");
		expect(
			dialog.getByText("A provider with this ID already exists"),
		).toBeInTheDocument();
		expect(api.requests.filter((r) => r.method !== "GET")).toEqual([]);
	});

	it("reports a failed connection check with the provider's status", async () => {
		mockApi([
			[
				"GET",
				/^\/api\/providers$/,
				() => [
					{ id: "p", name: null, type: "anthropic", apiKey: { env: "K" } },
				],
			],
			[
				"GET",
				/^\/api\/providers\/p\/models$/,
				() =>
					new Reply(502, {
						error: {
							code: "http_error",
							message: "Unauthorized",
							details: {
								status: 401,
								response: { error: "invalid key" },
								models: [],
							},
						},
					}),
			],
		]);
		await renderApp("/settings/providers");
		const p = await item("p");
		expect(p.getByText("Connection not checked")).toBeInTheDocument();
		await userEvent.click(p.getByRole("button", { name: "Test connection" }));
		expect(
			await p.findByText("Connection failed: HTTP 401: Unauthorized"),
		).toBeInTheDocument();
		expect(p.getByText(/invalid key/)).toBeInTheDocument();
	});

	it("deletes only the provider and keeps its stored key", async () => {
		const api = providerApi([
			{
				id: "a",
				name: null,
				type: "openai",
				apiKey: { secret: "a", hasSecret: true },
			},
			{ id: "b", name: null, type: "openai" },
		]);
		await renderApp("/settings/providers");
		const confirm = await openDialog("Delete", await item("a"));
		await userEvent.click(confirm.getByRole("button", { name: "Delete" }));
		await waitFor(() =>
			expect(screen.queryByRole("listitem", { name: "a" })).toBeNull(),
		);
		expect(screen.getByRole("listitem", { name: "b" })).toBeInTheDocument();
		// Other providers (possibly unknown to this page) may share the key.
		expect(
			api.requests
				.filter((r) => r.method !== "GET")
				.map((r) => [r.method, r.path]),
		).toEqual([["DELETE", "/api/providers/a"]]);
	});

	it.each([
		{ change: "deleting", open: "Delete", confirm: "Delete", left: null },
		{ change: "saving", open: "Edit", confirm: "Save", left: "Renamed" },
	])(
		"leaves a dialog opened for another provider while $change one",
		async ({ open, confirm, left }) => {
			const held = deferred();
			providerApi(
				[
					{ id: "a", name: "First", type: "openai" },
					{ id: "b", name: "Second", type: "openai" },
				],
				undefined,
				undefined,
				held.promise,
			);
			await renderApp("/settings/providers");
			const late = await openDialog(open, await item("First"));
			if (left !== null) {
				const name = late.getByRole("textbox", { name: "Name" });
				await userEvent.clear(name);
				await userEvent.type(name, left);
			}
			await userEvent.click(late.getByRole("button", { name: confirm }));
			await userEvent.keyboard("{Escape}");
			expect(screen.queryByRole("dialog")).toBeNull();

			await openDialog(open, await item("Second"));
			const next = screen.getByRole("dialog", { name: /Second/ });
			held.resolve();
			await waitFor(() =>
				expect(
					screen
						// Behind the dialog.
						.getAllByRole("listitem", { hidden: true })
						.map((element) => element.getAttribute("aria-label"))
						.filter((label) => label !== null),
				).toEqual(left === null ? ["Second"] : [left, "Second"]),
			);
			expect(next).toBeInTheDocument();
		},
	);

	it.each([
		{
			operation: "adding",
			open: () => openDialog("Add provider"),
			fill: async (dialog: Dialog) => {
				await userEvent.type(dialog.getByLabelText("Name"), "OpenAI");
				await userEvent.type(dialog.getByLabelText("API key"), KEY);
			},
			confirm: "Save",
			told: 'Could not add the provider "OpenAI"',
		},
		{
			operation: "saving",
			open: async () => openDialog("Edit", await item("First")),
			fill: async (dialog: Dialog) => {
				await userEvent.type(dialog.getByLabelText("Name"), "x");
				await userEvent.type(dialog.getByLabelText("API key"), KEY);
			},
			confirm: "Save",
			told: 'Could not save the provider "First"',
		},
		{
			operation: "deleting",
			open: async () => openDialog("Delete", await item("First")),
			fill: async () => {},
			confirm: "Delete",
			told: 'Could not delete the provider "First"',
		},
		{
			operation: "signing out of",
			open: async () => openDialog("Sign out", await item("Plan")),
			fill: async () => {},
			confirm: "Sign out",
			told: 'Could not sign out of ChatGPT for "Plan"',
		},
	])(
		"tells of a failure of $operation a provider after the dialog was closed",
		async ({ open, fill, confirm, told }) => {
			const held = deferred();
			const refuse = async () => {
				await held.promise;
				return new Reply(500, {
					error: { code: "internal", message: "Disk full" },
				});
			};
			providerApi(
				[
					{
						id: "a",
						name: "First",
						type: "openai",
						apiKey: { secret: "a", hasSecret: true },
					},
					{ id: "chat", name: "Plan", type: "chatgpt" },
				],
				new Map([["chat", SIGNED_IN]]),
				undefined,
				undefined,
				[
					["PUT", /^\/api\/secrets\//, refuse],
					["DELETE", /^\/api\/providers\/a$/, refuse],
					["POST", /^\/api\/providers\/chat\/chatgpt\/logout$/, refuse],
				],
			);
			await renderApp("/settings/providers");
			const dialog = await open();
			await fill(dialog);
			await userEvent.click(dialog.getByRole("button", { name: confirm }));
			await userEvent.keyboard("{Escape}");
			expect(screen.queryByRole("dialog")).toBeNull();
			held.resolve();
			await waitFor(() => expect(shownToasts()).toEqual([[told, "Disk full"]]));
			expect(document.body.innerHTML).not.toContain(KEY);
		},
	);

	it("adds a ChatGPT provider without a base URL, API key or headers", async () => {
		const api = providerApi();
		await renderApp("/settings/providers");
		const dialog = await openDialog("Add provider");
		await userEvent.type(dialog.getByLabelText("Name"), "chat");
		await chooseOption(
			dialog.getByRole("combobox", { name: "Type" }),
			"ChatGPT (plan usage)",
		);
		expect(dialog.queryByLabelText("Base URL")).toBeNull();
		expect(dialog.queryByLabelText("API key")).toBeNull();
		expect(
			dialog.queryByRole("combobox", { name: "API key source" }),
		).toBeNull();
		expect(dialog.queryByLabelText("Headers")).toBeNull();
		await userEvent.type(dialog.getByLabelText("Models"), "gpt-x");
		await userEvent.click(dialog.getByRole("button", { name: "Save" }));

		const chat = await item("chat");
		expect(await chat.findByText("Not signed in")).toBeInTheDocument();
		expect(chat.queryByText(/API key/)).toBeNull();
		// Not signed in yet, so the connection is not checked.
		expect(chat.getByText("Connection not checked")).toBeInTheDocument();
		expect(mutations(api)).toEqual([
			{
				method: "PUT",
				path: "/api/providers/chat",
				body: { name: "chat", type: "chatgpt", models: ["gpt-x"] },
			},
		]);
	});

	it("checks the connection after saving the models of a signed-in ChatGPT provider", async () => {
		const api = providerApi(
			[{ id: "chat", name: null, type: "chatgpt" }],
			new Map([["chat", SIGNED_IN]]),
		);
		await renderApp("/settings/providers");
		const chat = await item("chat");
		expect(
			await chat.findByText("Signed in as me@example.com"),
		).toBeInTheDocument();
		expect(chat.getByText("Connection not checked")).toBeInTheDocument();
		const dialog = await openDialog("Edit", chat);
		await userEvent.type(dialog.getByLabelText("Models"), "gpt-x");
		await userEvent.click(dialog.getByRole("button", { name: "Save" }));
		expect(
			await chat.findByText("Connected: 2 models available"),
		).toBeInTheDocument();
		expect(mutations(api)).toEqual([
			{
				method: "PUT",
				path: "/api/providers/chat",
				body: { type: "chatgpt", models: ["gpt-x"] },
			},
			{ method: "GET", path: "/api/providers/chat/models", body: undefined },
		]);
	});

	it("drops the connection fields when a provider becomes a ChatGPT one", async () => {
		const api = providerApi([
			{
				id: "p",
				name: null,
				type: "openai",
				baseURL: "https://example.com/v1",
				headers: { "X-Org": "acme" },
				apiKey: { secret: "p", hasSecret: true },
			},
		]);
		await renderApp("/settings/providers");
		const dialog = await openDialog("Edit", await item("p"));
		await chooseOption(
			dialog.getByRole("combobox", { name: "Type" }),
			"ChatGPT (plan usage)",
		);
		await userEvent.click(dialog.getByRole("button", { name: "Save" }));
		await waitFor(() =>
			expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
		);
		expect(
			api.requests
				.filter((r) => r.method === "PUT")
				.map((r) => [r.path, r.body]),
		).toEqual([["/api/providers/p", { type: "chatgpt" }]]);
	});

	it("shows the ChatGPT sign-in state of each chatgpt provider", async () => {
		providerApi(
			[
				{ id: "out", name: null, type: "chatgpt" },
				{ id: "in", name: null, type: "chatgpt" },
				{ id: "expired", name: null, type: "chatgpt" },
			],
			new Map([
				["in", SIGNED_IN],
				[
					"expired",
					{ status: "needs-sign-in", email: "me@example.com", expiresAt: null },
				],
			]),
		);
		await renderApp("/settings/providers");
		const state = async (name: string) =>
			(await item(name)).findByRole("status", {
				name: `ChatGPT sign-in of ${name}`,
			});

		const out = await item("out");
		await waitFor(async () =>
			expect(await state("out")).toHaveTextContent("Not signed in"),
		);
		expect(
			out.getByRole("button", { name: "Continue with ChatGPT" }),
		).toBeInTheDocument();

		const signedIn = await item("in");
		await waitFor(async () =>
			expect(await state("in")).toHaveTextContent(
				"Signed in as me@example.com",
			),
		);
		expect(
			signedIn.getByRole("button", { name: "Sign out" }),
		).toBeInTheDocument();
		expect(
			signedIn.queryByRole("button", { name: "Continue with ChatGPT" }),
		).toBeNull();

		const expired = await item("expired");
		await waitFor(async () =>
			expect(await state("expired")).toHaveTextContent(
				"Sign-in expired: sign in again",
			),
		);
		expect(
			expired.getByRole("button", { name: "Continue with ChatGPT" }),
		).toBeInTheDocument();
	});

	it("opens the ChatGPT sign-in page and waits until signed in", async () => {
		const open = vi.spyOn(window, "open").mockReturnValue(window);
		const chatgpt = new Map<string, ChatGptStatus>();
		const api = providerApi(
			[{ id: "chat", name: null, type: "chatgpt" }],
			chatgpt,
		);
		await renderApp("/settings/providers");
		const chat = await item("chat");
		await userEvent.click(
			await chat.findByRole("button", { name: "Continue with ChatGPT" }),
		);

		expect(
			await chat.findByText("Waiting for the sign-in in the new tab..."),
		).toBeInTheDocument();
		expect(open).toHaveBeenCalledWith(AUTHORIZE_URL, "_blank");
		expect(
			api.requests.filter((r) => r.path.endsWith("/chatgpt/login")),
		).toHaveLength(1);

		chatgpt.set("chat", SIGNED_IN);
		appEvents().onEvent({ type: "chatgpt", provider: "chat" });
		expect(
			await chat.findByText("Signed in as me@example.com"),
		).toBeInTheDocument();
		expect(chat.queryByText(/Waiting for the sign-in/)).toBeNull();
		// Signing in checks the connection.
		expect(
			await chat.findByText("Connected: 2 models available"),
		).toBeInTheDocument();
	});

	it("stops waiting for the ChatGPT sign-in when it expires or is canceled", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		vi.spyOn(window, "open").mockReturnValue(window);
		const api = providerApi(
			[{ id: "chat", name: null, type: "chatgpt" }],
			new Map(),
			10_000,
		);
		const logins = () =>
			api.requests.filter((r) => r.path.endsWith("/chatgpt/login")).length;
		await renderApp("/settings/providers");
		const chat = await item("chat");
		await userEvent.click(
			await chat.findByRole("button", { name: "Continue with ChatGPT" }),
		);
		expect(
			await chat.findByText(/Waiting for the sign-in/),
		).toBeInTheDocument();

		await vi.advanceTimersByTimeAsync(10_000);
		expect(
			await chat.findByText(
				"The sign-in was not completed in time. Try again.",
			),
		).toBeInTheDocument();
		expect(chat.queryByText(/Waiting for the sign-in/)).toBeNull();

		// It can be tried again, and canceled.
		await userEvent.click(
			chat.getByRole("button", { name: "Continue with ChatGPT" }),
		);
		expect(
			await chat.findByText(/Waiting for the sign-in/),
		).toBeInTheDocument();
		expect(logins()).toBe(2);
		await userEvent.click(chat.getByRole("button", { name: "Cancel" }));
		expect(chat.queryByText(/Waiting for the sign-in/)).toBeNull();
		expect(
			chat.getByRole("button", { name: "Continue with ChatGPT" }),
		).toBeInTheDocument();
	});

	it("links to the ChatGPT sign-in page when the new tab is blocked", async () => {
		vi.spyOn(window, "open").mockReturnValue(null);
		providerApi([{ id: "chat", name: null, type: "chatgpt" }]);
		await renderApp("/settings/providers");
		const chat = await item("chat");
		await userEvent.click(
			await chat.findByRole("button", { name: "Continue with ChatGPT" }),
		);
		const link = await chat.findByRole("link", {
			name: "Open the ChatGPT sign-in page",
		});
		expect(link).toHaveAttribute("href", AUTHORIZE_URL);
		expect(link).toHaveAttribute("target", "_blank");
		expect(chat.getByText(/blocked the new tab/)).toBeInTheDocument();
	});

	it("signs out of ChatGPT after confirmation", async () => {
		const api = providerApi(
			[{ id: "chat", name: null, type: "chatgpt" }],
			new Map([["chat", SIGNED_IN]]),
		);
		await renderApp("/settings/providers");
		const chat = await item("chat");
		const confirm = await openDialog("Sign out", chat);
		expect(api.requests.some((r) => r.path.endsWith("/logout"))).toBe(false);
		await userEvent.click(confirm.getByRole("button", { name: "Sign out" }));
		expect(await chat.findByText("Not signed in")).toBeInTheDocument();
		expect(
			api.requests.filter((r) => r.method === "POST").map((r) => r.path),
		).toEqual(["/api/providers/chat/chatgpt/logout"]);
	});
});
