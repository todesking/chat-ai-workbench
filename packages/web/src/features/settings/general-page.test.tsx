import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mockApi, Reply, renderApp, shownToasts } from "../../test-utils.tsx";

describe("general settings page", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		// Else the next test's page shows them.
		toast.dismiss();
	});

	it("switches the submit key", async () => {
		let settings = {
			defaultPresetId: null,
			titleGeneration: null,
			ui: { submitKey: "mod+enter" },
		};
		const api = mockApi([
			["GET", /^\/api\/config\/app$/, () => settings],
			[
				"PATCH",
				/^\/api\/config\/app$/,
				() => {
					settings = { ...settings, ui: { submitKey: "enter" } };
					return settings;
				},
			],
		]);
		await renderApp("/settings/general");
		const select = await screen.findByRole("combobox", {
			name: "Send messages with",
		});
		expect(select).toHaveTextContent("Cmd/Ctrl+Enter");
		await userEvent.click(select);
		await userEvent.click(
			await screen.findByRole("option", { name: /^Enter/ }),
		);
		await waitFor(() => expect(select).toHaveTextContent(/^Enter/));
		expect(
			api.requests.filter((r) => r.method === "PATCH").map((r) => r.body),
		).toEqual([{ ui: { submitKey: "enter" } }]);
	});

	it("tells when the submit key cannot be changed", async () => {
		mockApi([
			[
				"PATCH",
				/^\/api\/config\/app$/,
				() =>
					new Reply(500, {
						error: { code: "internal_error", message: "Disk full" },
					}),
			],
		]);
		await renderApp("/settings/general");
		const select = await screen.findByRole("combobox", {
			name: "Send messages with",
		});
		await userEvent.click(select);
		await userEvent.click(
			await screen.findByRole("option", { name: /^Enter/ }),
		);
		await waitFor(() =>
			expect(shownToasts()).toEqual([
				["Could not change the key to send messages with", "Disk full"],
			]),
		);
		expect(select).toHaveTextContent("Cmd/Ctrl+Enter");
	});

	it("creates a backup and shows its path", async () => {
		mockApi([
			[
				"POST",
				/^\/api\/backup$/,
				() => ({ path: "/data/backups/app-2026.sqlite" }),
			],
		]);
		await renderApp("/settings/general");
		expect(await screen.findByText("/data/config.json")).toBeInTheDocument();
		const backup = within(screen.getByRole("region", { name: "Backup" }));
		await userEvent.click(backup.getByRole("button", { name: "Back up now" }));
		expect(await backup.findByRole("status")).toHaveTextContent(
			"Backup created: /data/backups/app-2026.sqlite",
		);
	});

	it("shows a failed backup", async () => {
		mockApi([
			[
				"POST",
				/^\/api\/backup$/,
				() =>
					new Reply(500, {
						error: { code: "internal_error", message: "Disk full" },
					}),
			],
		]);
		await renderApp("/settings/general");
		await userEvent.click(
			await screen.findByRole("button", { name: "Back up now" }),
		);
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"Backup failed: Disk full",
		);
	});
});
