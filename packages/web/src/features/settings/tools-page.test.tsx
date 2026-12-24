import type { JsonObject } from "@caw/shared";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	type ApiRequest,
	type ApiRoute,
	appEvents,
	mockApi,
	Reply,
	renderApp,
} from "../../test-utils.tsx";

const webFetchSchema = {
	type: "object",
	properties: {
		maxChars: {
			type: "integer",
			default: 100000,
			description: "Upper limit, in characters",
			exclusiveMinimum: 0,
		},
		cacheMaxAge: { type: "integer", default: 3600, minimum: 0 },
	},
	additionalProperties: false,
};

const searchSchema = {
	type: "object",
	properties: { sites: { type: "array", items: { type: "string" } } },
};

function tools(webFetchDefaults: JsonObject = { cacheMaxAge: 60 }) {
	return [
		{
			name: "web_fetch",
			description: "Fetch a web page",
			optionsSchema: webFetchSchema,
			defaults: webFetchDefaults,
		},
		{
			name: "search",
			description: "Search the web",
			optionsSchema: searchSchema,
			defaults: {},
		},
	];
}

// The routes of a server that keeps the options saved. `beforeSave` can hold
// the response of a PUT.
function toolRoutes(beforeSave?: () => Promise<void>): ApiRoute[] {
	const saved = new Map<string | undefined, unknown>();
	const list = () =>
		tools().map((tool) => ({
			...tool,
			defaults: saved.get(tool.name) ?? tool.defaults,
		}));
	return [
		["GET", /^\/api\/tools$/, list],
		[
			"PUT",
			/^\/api\/tools\/([^/]+)\/options$/,
			async ({ params, body }) => {
				await beforeSave?.();
				saved.set(params[0], body);
				return list().find((tool) => tool.name === params[0]);
			},
		],
	];
}

function puts(requests: ApiRequest[]) {
	return requests
		.filter((r) => r.method === "PUT")
		.map((r) => ({ path: r.path, body: r.body }));
}

async function toolSection(name: string) {
	return within(await screen.findByRole("region", { name }));
}

describe("tools settings page", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("lists the tools with their default options", async () => {
		mockApi([["GET", /^\/api\/tools$/, () => tools()]]);
		await renderApp("/settings/tools");
		const webFetch = await toolSection("web_fetch");
		expect(webFetch.getByText("Fetch a web page")).toBeInTheDocument();
		const maxChars = webFetch.getByLabelText("maxChars");
		expect(maxChars).toHaveValue("");
		expect(maxChars).toHaveAttribute("placeholder", "100000");
		expect(
			webFetch.getByText("Upper limit, in characters (more than 0)"),
		).toBeInTheDocument();
		expect(webFetch.getByLabelText("cacheMaxAge")).toHaveValue("60");
		expect(webFetch.getByRole("button", { name: "Save" })).toBeDisabled();
		expect(
			webFetch.getByRole("button", { name: "Reset to defaults" }),
		).toBeEnabled();

		// A schema the form cannot hold is edited as JSON.
		const search = await toolSection("search");
		expect(search.getByText("Search the web")).toBeInTheDocument();
		expect(search.getByLabelText("search options")).toHaveValue("");
		expect(
			search.getByRole("button", { name: "Reset to defaults" }),
		).toBeDisabled();
		expect(screen.getByRole("link", { name: "Tools" })).toHaveAttribute(
			"href",
			"/settings/tools",
		);
	});

	it("tells which provider types have a tool the provider runs", async () => {
		const [webFetch, search] = tools();
		mockApi([
			[
				"GET",
				/^\/api\/tools$/,
				() => [webFetch, { ...search, providerTypes: ["openai", "chatgpt"] }],
			],
		]);
		await renderApp("/settings/tools");
		expect(
			(await toolSection("search")).getByText(
				"Available only with providers of these types: OpenAI, ChatGPT (plan usage).",
			),
		).toBeInTheDocument();
		expect(
			(await toolSection("web_fetch")).queryByText(/^Available only/),
		).toBeNull();
	});

	it("saves only the options entered in the form", async () => {
		const api = mockApi(toolRoutes());
		await renderApp("/settings/tools");
		const webFetch = await toolSection("web_fetch");
		await userEvent.type(webFetch.getByLabelText("maxChars"), "500");
		await userEvent.clear(webFetch.getByLabelText("cacheMaxAge"));
		await userEvent.click(webFetch.getByRole("button", { name: "Save" }));

		expect(await webFetch.findByRole("status")).toHaveTextContent("Saved");
		expect(puts(api.requests)).toEqual([
			{ path: "/api/tools/web_fetch/options", body: { maxChars: 500 } },
		]);
		expect(webFetch.getByLabelText("maxChars")).toHaveValue("500");
		expect(webFetch.getByLabelText("cacheMaxAge")).toHaveValue("");
		expect(webFetch.getByRole("button", { name: "Save" })).toBeDisabled();

		const search = await toolSection("search");
		await userEvent.type(
			search.getByLabelText("search options"),
			'{{"sites": [["a"]}',
		);
		await userEvent.click(search.getByRole("button", { name: "Save" }));
		await waitFor(() => expect(puts(api.requests)).toHaveLength(2));
		expect(puts(api.requests)[1]).toEqual({
			path: "/api/tools/search/options",
			body: { sites: ["a"] },
		});
	});

	it("does not save options the form cannot read", async () => {
		const api = mockApi([["GET", /^\/api\/tools$/, () => tools()]]);
		await renderApp("/settings/tools");
		const webFetch = await toolSection("web_fetch");
		const maxChars = webFetch.getByLabelText("maxChars");
		await userEvent.type(maxChars, "lots");
		expect(maxChars).toHaveAttribute("aria-invalid", "true");
		expect(webFetch.getByText("Enter a number")).toBeInTheDocument();
		expect(webFetch.getByRole("button", { name: "Save" })).toBeDisabled();
		expect(puts(api.requests)).toEqual([]);
	});

	it("resets the options to the defaults", async () => {
		const api = mockApi(toolRoutes());
		await renderApp("/settings/tools");
		const webFetch = await toolSection("web_fetch");
		await userEvent.click(
			webFetch.getByRole("button", { name: "Reset to defaults" }),
		);
		await waitFor(() =>
			expect(webFetch.getByLabelText("cacheMaxAge")).toHaveValue(""),
		);
		expect(webFetch.getByLabelText("cacheMaxAge")).toHaveAttribute(
			"placeholder",
			"3600",
		);
		expect(puts(api.requests)).toEqual([
			{ path: "/api/tools/web_fetch/options", body: {} },
		]);
		expect(
			webFetch.getByRole("button", { name: "Reset to defaults" }),
		).toBeDisabled();
	});

	// Holds the response of the first PUT until `release` is called.
	function holdFirstPut() {
		const { promise, resolve: release } = Promise.withResolvers<void>();
		let held = false;
		const api = mockApi(
			toolRoutes(async () => {
				if (held) return;
				held = true;
				await promise;
			}),
		);
		return { api, release };
	}

	it("keeps the edits made while saving", async () => {
		const { api, release } = holdFirstPut();
		await renderApp("/settings/tools");
		const webFetch = await toolSection("web_fetch");
		const save = webFetch.getByRole("button", { name: "Save" });
		const reset = webFetch.getByRole("button", { name: "Reset to defaults" });
		await userEvent.type(webFetch.getByLabelText("maxChars"), "500");
		await userEvent.click(save);
		await waitFor(() => expect(puts(api.requests)).toHaveLength(1));
		await userEvent.clear(webFetch.getByLabelText("cacheMaxAge"));
		await userEvent.type(webFetch.getByLabelText("cacheMaxAge"), "30");
		expect(save).toBeDisabled();
		expect(reset).toBeDisabled();

		release();
		await waitFor(() => expect(save).toBeEnabled());
		expect(webFetch.getByLabelText("cacheMaxAge")).toHaveValue("30");
		expect(webFetch.queryByRole("status")).toBeNull();

		await userEvent.click(save);
		expect(await webFetch.findByRole("status")).toHaveTextContent("Saved");
		expect(puts(api.requests)[1]).toEqual({
			path: "/api/tools/web_fetch/options",
			body: { maxChars: 500, cacheMaxAge: 30 },
		});
	});

	it("keeps the edits made while resetting", async () => {
		const { api, release } = holdFirstPut();
		await renderApp("/settings/tools");
		const webFetch = await toolSection("web_fetch");
		const reset = webFetch.getByRole("button", { name: "Reset to defaults" });
		await userEvent.click(reset);
		await waitFor(() => expect(puts(api.requests)).toHaveLength(1));
		await userEvent.type(webFetch.getByLabelText("maxChars"), "500");
		expect(webFetch.getByRole("button", { name: "Save" })).toBeDisabled();
		expect(reset).toBeDisabled();

		release();
		await waitFor(() => expect(reset).toBeEnabled());
		expect(webFetch.getByLabelText("maxChars")).toHaveValue("500");
		expect(webFetch.queryByRole("status")).toBeNull();
	});

	it("shows the options the server rejected on their fields", async () => {
		mockApi([
			["GET", /^\/api\/tools$/, () => tools()],
			[
				"PUT",
				/^\/api\/tools\/([^/]+)\/options$/,
				() =>
					new Reply(400, {
						error: {
							code: "invalid_settings",
							message: "Invalid options of tool web_fetch",
							details: {
								issues: [
									{ path: ["maxChars"], message: "Too big" },
									{ path: [], message: "Something else" },
								],
							},
						},
					}),
			],
		]);
		await renderApp("/settings/tools");
		const webFetch = await toolSection("web_fetch");
		const maxChars = webFetch.getByLabelText("maxChars");
		await userEvent.type(maxChars, "99");
		await userEvent.click(webFetch.getByRole("button", { name: "Save" }));

		expect(await webFetch.findByText("Too big")).toBeInTheDocument();
		expect(maxChars).toHaveAttribute("aria-invalid", "true");
		expect(webFetch.getByText("Something else")).toBeInTheDocument();
		expect(maxChars).toHaveValue("99");
		expect(webFetch.queryByRole("alert")).toBeNull();

		// Cleared once the options are edited again.
		await userEvent.type(maxChars, "9");
		expect(webFetch.queryByText("Too big")).toBeNull();
		expect(maxChars).not.toHaveAttribute("aria-invalid");
	});

	it("shows other errors of a save", async () => {
		mockApi([
			["GET", /^\/api\/tools$/, () => tools()],
			[
				"PUT",
				/^\/api\/tools\/([^/]+)\/options$/,
				() =>
					new Reply(409, {
						error: {
							code: "config_invalid",
							message: "config.json is invalid",
						},
					}),
			],
		]);
		await renderApp("/settings/tools");
		const webFetch = await toolSection("web_fetch");
		await userEvent.type(webFetch.getByLabelText("maxChars"), "99");
		await userEvent.click(webFetch.getByRole("button", { name: "Save" }));
		expect(await webFetch.findByRole("alert")).toHaveTextContent(
			"Could not save: config.json is invalid",
		);
	});

	it("follows the defaults changed elsewhere", async () => {
		let defaults: JsonObject = { cacheMaxAge: 60 };
		mockApi([["GET", /^\/api\/tools$/, () => tools(defaults)]]);
		await renderApp("/settings/tools");
		const webFetch = await toolSection("web_fetch");
		expect(webFetch.getByLabelText("cacheMaxAge")).toHaveValue("60");

		defaults = { maxChars: 10 };
		appEvents().onEvent({ type: "config" });
		await waitFor(() =>
			expect(webFetch.getByLabelText("maxChars")).toHaveValue("10"),
		);
		expect(webFetch.getByLabelText("cacheMaxAge")).toHaveValue("");
	});
});
