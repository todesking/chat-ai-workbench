import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Provider } from "../../lib/api-types.ts";
import { mockApi, Reply, renderApp } from "../../test-utils.tsx";

const KEY = "sk-very-secret-value";

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

// A provider store behind the mocked API.
function providerApi(initial: Provider[] = []) {
	const providers = new Map<string, unknown>(initial.map((p) => [p.name, p]));
	const secrets = new Set<string>(
		initial.flatMap((p) =>
			p.apiKey !== undefined && "secret" in p.apiKey && p.apiKey.hasSecret
				? [p.apiKey.secret]
				: [],
		),
	);
	const view = (name: string, body: unknown): unknown => {
		if (!isRecord(body)) return body;
		const { apiKey } = body;
		return isRecord(apiKey) && typeof apiKey.secret === "string"
			? {
					name,
					...body,
					apiKey: {
						secret: apiKey.secret,
						hasSecret: secrets.has(apiKey.secret),
					},
				}
			: { name, ...body };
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
			({ params, body }) => {
				const name = params[0] ?? "";
				const saved = view(name, body);
				providers.set(name, saved);
				return saved;
			},
		],
		[
			"DELETE",
			/^\/api\/providers\/([^/]+)$/,
			({ params }) => {
				providers.delete(params[0] ?? "");
				return undefined;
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

async function item(name: string) {
	return within(await screen.findByRole("listitem", { name }));
}

describe("providers page", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("stores a directly entered key as a secret and never shows it again", async () => {
		const api = providerApi();
		const { queryClient } = await renderApp("/settings/providers");
		expect(await screen.findByText(/No providers yet/)).toBeInTheDocument();

		const dialog = await openDialog("Add provider");
		await userEvent.type(dialog.getByLabelText("Name"), "openai");
		expect(
			dialog.getByRole("combobox", { name: "API key source" }),
		).toHaveTextContent("Enter directly");
		const keyInput = dialog.getByLabelText("API key");
		expect(keyInput).toHaveAttribute("type", "password");
		await userEvent.type(keyInput, KEY);
		await userEvent.click(dialog.getByRole("button", { name: "Save" }));

		const openai = await item("openai");
		expect(
			await openai.findByText("Connected: 2 models available"),
		).toBeInTheDocument();
		expect(openai.getByText("Entered directly: Set")).toBeInTheDocument();
		expect(mutations(api)).toEqual([
			{ method: "PUT", path: "/api/secrets/openai", body: { value: KEY } },
			{
				method: "PUT",
				path: "/api/providers/openai",
				body: { type: "openai", apiKey: { secret: "openai" } },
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
					type: "openai",
					models: ["custom-model"],
					apiKey: { secret: "openai" },
				},
			},
		]);
	});

	it("sends an environment variable or a command as the key source", async () => {
		const api = providerApi([
			{
				name: "local",
				type: "openai-compatible",
				baseURL: "http://localhost:11434/v1",
			},
		]);
		await renderApp("/settings/providers");
		const local = await item("local");
		expect(local.getByText("No API key")).toBeInTheDocument();

		let dialog = await openDialog("Edit", local);
		expect(dialog.getByLabelText("Name")).toBeDisabled();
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
		const api = providerApi([{ name: "taken", type: "google" }]);
		await renderApp("/settings/providers");
		const dialog = await openDialog("Add provider");
		await userEvent.click(dialog.getByRole("button", { name: "Save" }));
		expect(dialog.getByLabelText("Name")).toHaveAttribute(
			"aria-invalid",
			"true",
		);
		expect(dialog.getByText("Enter the API key")).toBeInTheDocument();

		await userEvent.type(dialog.getByLabelText("Name"), "taken");
		expect(
			dialog.getByText("A provider with this name already exists"),
		).toBeInTheDocument();
		expect(api.requests.filter((r) => r.method !== "GET")).toEqual([]);
	});

	it("reports a failed connection check with the provider's status", async () => {
		mockApi([
			[
				"GET",
				/^\/api\/providers$/,
				() => [{ name: "p", type: "anthropic", apiKey: { env: "K" } }],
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

	it("deletes a provider along with its stored key", async () => {
		const api = providerApi([
			{ name: "a", type: "openai", apiKey: { secret: "a", hasSecret: true } },
			{
				name: "b",
				type: "openai",
				apiKey: { secret: "shared", hasSecret: true },
			},
			{
				name: "c",
				type: "openai",
				apiKey: { secret: "shared", hasSecret: true },
			},
		]);
		await renderApp("/settings/providers");
		let confirm = await openDialog("Delete", await item("a"));
		await userEvent.click(confirm.getByRole("button", { name: "Delete" }));
		await waitFor(() =>
			expect(screen.queryByRole("listitem", { name: "a" })).toBeNull(),
		);
		// A key another provider still uses is kept.
		confirm = await openDialog("Delete", await item("b"));
		await userEvent.click(confirm.getByRole("button", { name: "Delete" }));
		await waitFor(() =>
			expect(screen.queryByRole("listitem", { name: "b" })).toBeNull(),
		);
		expect(
			api.requests.filter((r) => r.method === "DELETE").map((r) => r.path),
		).toEqual(["/api/providers/a", "/api/secrets/a", "/api/providers/b"]);
	});
});
