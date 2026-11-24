import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConfigStatus } from "../../lib/api-types.ts";
import { queryKeys } from "../../lib/queries.ts";
import { mockApi, Reply, renderApp } from "../../test-utils.tsx";

const INVALID: ConfigStatus = {
	configPath: "/data/config.json",
	error: {
		kind: "schema",
		message: "config.json does not match the schema",
		issues: [{ path: ["presets", 0, "name"], message: "Expected string" }],
	},
};

const VALID: ConfigStatus = { configPath: "/data/config.json", error: null };

describe("config banner", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("shows the load error until the file is fixed", async () => {
		let status = INVALID;
		const api = mockApi([
			["GET", /^\/api\/config\/status$/, () => status],
			["GET", /^\/api\/presets$/, () => []],
		]);
		const { queryClient } = await renderApp("/");
		const banner = await screen.findByRole("alert");
		expect(banner).toHaveTextContent(
			"The configuration file could not be loaded",
		);
		expect(banner).toHaveTextContent(
			"/data/config.json: config.json does not match the schema",
		);
		expect(banner).toHaveTextContent("presets.0.name: Expected string");

		const presetLoads = () =>
			api.requests.filter((r) => r.path === "/api/presets").length;
		await waitFor(() => expect(presetLoads()).toBe(1));
		status = VALID;
		await queryClient.refetchQueries({ queryKey: queryKeys.configStatus });
		await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
		// The settings are loaded again from the fixed file.
		await waitFor(() => expect(presetLoads()).toBe(2));
	});

	it("checks the file again when a change is refused because it is invalid", async () => {
		let status = VALID;
		mockApi([
			["GET", /^\/api\/config\/status$/, () => status],
			[
				"PATCH",
				/^\/api\/config\/app$/,
				() => {
					status = INVALID;
					return new Reply(409, {
						error: {
							code: "config_invalid",
							message: "config.json is invalid",
						},
					});
				},
			],
		]);
		await renderApp("/settings/general");
		const select = await screen.findByRole("combobox", {
			name: "Send messages with",
		});
		expect(screen.queryByRole("alert")).toBeNull();
		await userEvent.click(select);
		await userEvent.click(
			await screen.findByRole("option", { name: /^Enter/ }),
		);
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"The configuration file could not be loaded",
		);
	});
});
