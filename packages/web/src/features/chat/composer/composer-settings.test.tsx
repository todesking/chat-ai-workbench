import type { GenerationSettings, JsonObject } from "@caw/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createQueryClient } from "../../../api/query-client.ts";
import {
	chooseModel,
	mockApi,
	UnsavedChangesHarness,
} from "../../../test-utils.tsx";
import { ComposerSettings } from "./composer-settings.tsx";
import { ComposerSettingsDialogs } from "./composer-settings-dialogs.tsx";

const preset = {
	id: "p1",
	name: "Default",
	settings: { provider: "p", model: "m", system: "Hi" },
};

const base: GenerationSettings = {
	presetId: "p1",
	provider: "p",
	model: "m",
	system: "Hi",
};

function Harness() {
	const [patch, setPatch] = useState<JsonObject>({});
	return (
		<ComposerSettingsDialogs base={base} patch={patch} onPatchChange={setPatch}>
			<ComposerSettings
				base={base}
				loading={false}
				error={null}
				patch={patch}
				onPatchChange={setPatch}
			/>
		</ComposerSettingsDialogs>
	);
}

function renderSettings(presetSettings: GenerationSettings = preset.settings) {
	mockApi([
		[
			"GET",
			/^\/api\/presets$/,
			() => [{ ...preset, settings: presetSettings }],
		],
		[
			"GET",
			/^\/api\/providers$/,
			() => [{ id: "p", name: null, type: "openai" }],
		],
		[
			"GET",
			/^\/api\/providers\/p\/models$/,
			() => ({ models: [{ id: "m" }, { id: "other" }] }),
		],
	]);
	render(
		<QueryClientProvider client={createQueryClient()}>
			<UnsavedChangesHarness>
				<Harness />
			</UnsavedChangesHarness>
		</QueryClientProvider>,
	);
}

function tableRows(table: HTMLElement): string[][] {
	return within(table)
		.getAllByRole("row")
		.slice(1)
		.map((row) =>
			within(row)
				.getAllByRole("cell")
				.map((cell) => cell.textContent ?? ""),
		);
}

describe("ComposerSettings", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("shows the differences from the preset once the settings are modified", async () => {
		renderSettings();
		const user = userEvent.setup();
		await waitFor(() =>
			expect(screen.getByRole("button", { name: "Preset" })).toHaveTextContent(
				/^Default$/,
			),
		);

		await user.click(
			screen.getByRole("button", { name: "Generation settings" }),
		);
		const editor = within(await screen.findByRole("dialog"));
		await chooseModel(
			await editor.findByRole("combobox", { name: "Model" }),
			"other",
		);
		await user.click(editor.getByRole("button", { name: "Apply" }));
		expect(
			await screen.findByRole("button", { name: "Preset" }),
		).toHaveTextContent("Default(modified)");

		await user.click(
			screen.getByRole("button", { name: "View diff from the preset" }),
		);
		const dialog = within(
			await screen.findByRole("dialog", {
				name: 'Changes from preset "Default"',
			}),
		);
		const table = await dialog.findByRole("table", {
			name: "Settings differences",
		});
		expect(
			within(table)
				.getAllByRole("columnheader")
				.map((cell) => cell.textContent),
		).toEqual(["Setting", "Change", "Preset", "Next message"]);
		expect(tableRows(table)).toEqual([["model", "Changed", '"m"', '"other"']]);
	});

	it("shows the prefetchUrls the preset has and the settings lack", async () => {
		renderSettings({
			...preset.settings,
			prefetchUrls: { onError: "fail", maxUrls: 5 },
		});
		const user = userEvent.setup();
		await user.click(
			await screen.findByRole("button", { name: "View diff from the preset" }),
		);
		const dialog = within(
			await screen.findByRole("dialog", {
				name: 'Changes from preset "Default"',
			}),
		);
		const table = await dialog.findByRole("table", {
			name: "Settings differences",
		});
		expect(tableRows(table)).toEqual([
			["prefetchUrls.maxUrls", "Removed", "5", "Unset"],
			["prefetchUrls.onError", "Removed", '"fail"', "Unset"],
		]);
	});

	it("shows no diff button for settings that match the preset", async () => {
		renderSettings();
		await waitFor(() =>
			expect(screen.getByRole("button", { name: "Preset" })).toHaveTextContent(
				/^Default$/,
			),
		);
		expect(
			screen.queryByRole("button", { name: "View diff from the preset" }),
		).not.toBeInTheDocument();
	});
});
