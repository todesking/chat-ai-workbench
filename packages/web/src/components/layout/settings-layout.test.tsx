import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mockApi, renderApp } from "../../test-utils.tsx";

function settingsNav() {
	return within(screen.getByRole("navigation", { name: "Settings" }));
}

describe("SettingsLayout", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("switches between the settings pages", async () => {
		mockApi();
		const { router } = await renderApp("/settings/providers");
		const user = userEvent.setup();
		expect(
			await screen.findByRole("heading", { name: "Providers" }),
		).toBeInTheDocument();
		expect(
			settingsNav()
				.getAllByRole("link")
				.map((link) => link.textContent),
		).toEqual(["Providers", "Presets", "Tools", "General"]);
		expect(
			settingsNav().getByRole("link", { name: "Providers" }),
		).toHaveAttribute("aria-current", "page");

		for (const [name, path] of [
			["Presets", "/settings/presets"],
			["Tools", "/settings/tools"],
			["General", "/settings/general"],
			["Providers", "/settings/providers"],
		] as const) {
			await user.click(settingsNav().getByRole("link", { name }));
			expect(
				await screen.findByRole("heading", { level: 1, name }),
			).toBeInTheDocument();
			expect(router.state.location.pathname).toBe(path);
			const current = settingsNav()
				.getAllByRole("link")
				.filter((link) => link.getAttribute("aria-current") === "page");
			expect(current.map((link) => link.textContent)).toEqual([name]);
		}
	});
});
