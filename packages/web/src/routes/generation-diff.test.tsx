import type { GenerationSettings } from "@caw/core/shared";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GenerationSnapshot } from "../lib/api-types.ts";
import { type ApiRoute, mockApi, Reply, renderApp } from "../test-utils.tsx";

const presetSettings = {
	provider: "p",
	model: "model-1",
	system: "You are helpful.\nAnswer briefly.",
	params: { temperature: 0.5 },
};

function snapshot(
	id: string,
	settings: GenerationSettings,
	overrides: Partial<GenerationSnapshot> = {},
): GenerationSnapshot {
	return {
		id,
		conversationId: "c1",
		purpose: "reply",
		presetId: settings.presetId ?? null,
		provider: settings.provider,
		model: settings.model,
		settings,
		providerSnapshot: { type: "openai" },
		inputMessageIds: [],
		status: "complete",
		usage: null,
		finishReason: "stop",
		error: null,
		startedAt: 1000,
		finishedAt: 2000,
		messageId: `m-${id}`,
		previousGenerationId: null,
		previousVersionGenerationId: null,
		output: [],
		toolOptions: null,
		projectContext: null,
		llmCalls: [],
		toolRuns: [],
		...overrides,
	};
}

function routes(
	generations: GenerationSnapshot[],
	presets: unknown[] = [
		{ id: "p1", name: "Preset One", settings: presetSettings },
	],
): ApiRoute[] {
	return [
		[
			"GET",
			/^\/api\/generations\/([^/]+)$/,
			({ params }) =>
				generations.find((g) => g.id === params[0]) ??
				new Reply(404, {
					error: { code: "not_found", message: "Generation not found" },
				}),
		],
		["GET", /^\/api\/presets$/, () => presets],
	];
}

async function openDiff() {
	await screen.findByRole("tabpanel");
	await userEvent.click(screen.getByRole("tab", { name: "Diff" }));
	return within(screen.getByRole("tabpanel"));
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

function compareWith() {
	return screen.getByRole("combobox", { name: "Compare with" });
}

const modified: GenerationSettings = {
	...presetSettings,
	presetId: "p1",
	system: "You are helpful.\nAnswer in detail.",
	params: { temperature: 0.9, topP: 0.8 },
};

describe("settings diff tab", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("compares with the preset's current values by default", async () => {
		mockApi(routes([snapshot("g1", modified)]));
		await renderApp("/generations/g1");
		const panel = await openDiff();
		expect(
			await panel.findByText(/Compared with the current values/),
		).toHaveTextContent(
			'Compared with the current values of preset "Preset One".',
		);
		expect(compareWith()).toHaveTextContent("Preset");

		const table = panel.getByRole("table", { name: "Settings differences" });
		expect(
			within(table)
				.getAllByRole("columnheader")
				.map((cell) => cell.textContent),
		).toEqual(["Setting", "Change", "Preset", "This generation"]);
		expect(tableRows(table)).toEqual([
			["params.temperature", "Changed", "0.5", "0.9"],
			["params.topP", "Added", "Unset", "0.8"],
		]);

		const prompt = panel.getByRole("region", {
			name: "System prompt differences",
		});
		expect(prompt.querySelectorAll("del")).toHaveLength(1);
		expect(prompt.querySelector("del")?.textContent).toBe("Answer briefly.");
		expect(prompt.querySelector("ins")?.textContent).toBe("Answer in detail.");
		expect(
			Array.from(prompt.querySelectorAll("mark"), (mark) => mark.textContent),
		).toEqual(["briefly", "in detail"]);
		expect(prompt).toHaveTextContent("You are helpful.");
	});

	it("collapses unchanged lines far from the changes until expanded", async () => {
		const lines = Array.from({ length: 10 }, (_, i) => `Line ${i + 1}`);
		const changed = [...lines];
		changed[9] = "Line ten";
		mockApi(
			routes(
				[
					snapshot("g1", {
						...presetSettings,
						presetId: "p1",
						system: changed.join("\n"),
					}),
				],
				[
					{
						id: "p1",
						name: "Preset One",
						settings: { ...presetSettings, system: lines.join("\n") },
					},
				],
			),
		);
		await renderApp("/generations/g1");
		const panel = await openDiff();
		const prompt = await panel.findByRole("region", {
			name: "System prompt differences",
		});
		expect(within(prompt).queryByText("Line 1")).toBeNull();
		expect(within(prompt).getByText("Line 7")).toBeInTheDocument();
		expect(panel.getByText("No differences.")).toBeInTheDocument();
		await userEvent.click(
			within(prompt).getByRole("button", { name: "6 lines unchanged" }),
		);
		expect(within(prompt).queryByRole("button")).toBeNull();
		expect(within(prompt).getByText("Line 1")).toBeInTheDocument();
		expect(within(prompt).getByText("Line 6")).toBeInTheDocument();
	});

	it("tells when the generation has no preset", async () => {
		const { presetId, ...settings } = modified;
		mockApi(routes([snapshot("g1", settings)]));
		await renderApp("/generations/g1");
		const panel = await openDiff();
		// Without a preset to compare with, the previous reply is chosen.
		expect(
			await panel.findByText("There is no previous reply in this branch."),
		).toBeInTheDocument();
		expect(compareWith()).toHaveTextContent("Previous reply");

		await userEvent.click(compareWith());
		await userEvent.click(
			await screen.findByRole("option", { name: "Preset" }),
		);
		expect(
			await panel.findByText("This generation has no preset."),
		).toBeInTheDocument();
		expect(panel.queryByRole("table")).toBeNull();
	});

	it("tells when the preset has been deleted", async () => {
		mockApi(routes([snapshot("g1", modified)], []));
		await renderApp("/generations/g1");
		await openDiff();
		await screen.findByText("There is no previous reply in this branch.");
		await userEvent.click(compareWith());
		await userEvent.click(
			await screen.findByRole("option", { name: "Preset" }),
		);
		expect(
			await screen.findByText(
				"The preset of this generation (p1) has been deleted.",
			),
		).toBeInTheDocument();
	});

	it("compares with the previous reply, presetId included", async () => {
		const api = mockApi(
			routes(
				[
					snapshot(
						"g2",
						{
							provider: "p",
							model: "model-2",
							presetId: "p2",
							system: "You are helpful.\nAnswer briefly.",
							params: { temperature: 0.5 },
							maxSteps: 3,
						},
						{ previousGenerationId: "g1" },
					),
					snapshot("g1", { ...presetSettings, presetId: "p1" }),
				],
				[
					{ id: "p1", name: "Preset One", settings: presetSettings },
					{ id: "p2", name: "Preset Two", settings: presetSettings },
				],
			),
		);
		await renderApp("/generations/g2");
		const panel = await openDiff();
		await panel.findByText(/Compared with the current values/);
		expect(api.requests.some((r) => r.path === "/api/generations/g1")).toBe(
			false,
		);

		await userEvent.click(compareWith());
		await userEvent.click(
			await screen.findByRole("option", { name: "Previous reply" }),
		);
		const table = await panel.findByRole("table", {
			name: "Settings differences",
		});
		expect(
			within(table)
				.getAllByRole("columnheader")
				.map((cell) => cell.textContent),
		).toEqual(["Setting", "Change", "Previous reply", "This generation"]);
		expect(tableRows(table)).toEqual([
			["model", "Changed", '"model-1"', '"model-2"'],
			["presetId", "Changed", "Preset One", "Preset Two"],
			["maxSteps", "Added", "Unset", "3"],
		]);
		expect(
			panel.getByText(/Compared with the settings of the/),
		).toBeInTheDocument();
		expect(panel.getByRole("link", { name: "previous reply" })).toHaveAttribute(
			"href",
			"/generations/g1",
		);
		const prompt = panel.getByRole("region", { name: "System prompt" });
		expect(within(prompt).getByText("No differences.")).toBeInTheDocument();
	});

	it("compares with the previous version of the reply", async () => {
		const api = mockApi(
			routes([
				snapshot(
					"g3",
					{
						...presetSettings,
						presetId: "p1",
						model: "model-2",
						system: "You are helpful.\nAnswer in detail.",
					},
					{ previousGenerationId: "g1", previousVersionGenerationId: "g2" },
				),
				snapshot("g2", { ...presetSettings, presetId: "p1" }),
				snapshot("g1", { ...presetSettings, presetId: "p1", maxSteps: 2 }),
			]),
		);
		await renderApp("/generations/g3");
		const panel = await openDiff();
		await panel.findByText(/Compared with the current values/);

		await userEvent.click(compareWith());
		const options = await screen.findAllByRole("option");
		expect(options.map((option) => option.textContent)).toEqual([
			"Preset",
			"Previous reply",
			"Previous version",
		]);
		await userEvent.click(
			screen.getByRole("option", { name: "Previous version" }),
		);
		const table = await panel.findByRole("table", {
			name: "Settings differences",
		});
		expect(
			within(table)
				.getAllByRole("columnheader")
				.map((cell) => cell.textContent),
		).toEqual(["Setting", "Change", "Previous version", "This generation"]);
		expect(tableRows(table)).toEqual([
			["model", "Changed", '"model-1"', '"model-2"'],
		]);
		expect(
			panel.getByText(/Compared with the settings of the reply's/),
		).toHaveTextContent(
			"Compared with the settings of the reply's previous version.",
		);
		expect(
			panel.getByRole("link", { name: "previous version" }),
		).toHaveAttribute("href", "/generations/g2");
		const prompt = panel.getByRole("region", {
			name: "System prompt differences",
		});
		expect(prompt).toHaveTextContent("Answer briefly.");
		expect(prompt).toHaveTextContent("Answer in detail.");
		expect(api.requests.some((r) => r.path === "/api/generations/g1")).toBe(
			false,
		);
	});

	it("tells when there is no previous version", async () => {
		mockApi(routes([snapshot("g1", presetSettings)], []));
		await renderApp("/generations/g1");
		await openDiff();
		await screen.findByText("There is no previous reply in this branch.");
		await userEvent.click(compareWith());
		await userEvent.click(
			await screen.findByRole("option", { name: "Previous version" }),
		);
		expect(
			await screen.findByText("There is no previous version of this reply."),
		).toBeInTheDocument();
	});

	it("tells when the previous version's generation is gone", async () => {
		mockApi(
			routes(
				[snapshot("g2", presetSettings, { previousVersionGenerationId: "g1" })],
				[],
			),
		);
		await renderApp("/generations/g2");
		await openDiff();
		await screen.findByText("There is no previous reply in this branch.");
		await userEvent.click(compareWith());
		await userEvent.click(
			await screen.findByRole("option", { name: "Previous version" }),
		);
		expect(
			await screen.findByText(
				"The previous version's generation does not exist.",
			),
		).toBeInTheDocument();
	});

	it("shows only that the settings are the same", async () => {
		mockApi(routes([snapshot("g1", { ...presetSettings, presetId: "p1" })]));
		await renderApp("/generations/g1");
		const panel = await openDiff();
		expect(
			await panel.findByText(
				'Same as the current values of preset "Preset One".',
			),
		).toBeInTheDocument();
		expect(panel.queryByRole("table")).toBeNull();
		expect(panel.queryByRole("region", { name: "System prompt" })).toBeNull();

		await userEvent.click(compareWith());
		await userEvent.click(
			await screen.findByRole("option", { name: "Previous reply" }),
		);
		expect(
			await panel.findByText("There is no previous reply in this branch."),
		).toBeInTheDocument();
	});

	it("shows that the settings are the same as the previous reply", async () => {
		const settings = { ...presetSettings, presetId: "p1" };
		mockApi(
			routes(
				[
					snapshot("g2", settings, { previousGenerationId: "g1" }),
					snapshot("g1", settings),
				],
				[],
			),
		);
		await renderApp("/generations/g2");
		const panel = await openDiff();
		expect(
			await panel.findByText(/Same as the settings of the/),
		).toHaveTextContent("Same as the settings of the previous reply.");
		expect(panel.getByRole("link", { name: "previous reply" })).toHaveAttribute(
			"href",
			"/generations/g1",
		);
		expect(panel.queryByRole("table")).toBeNull();
	});

	it("opens the diff with the preset from the overview's View diff", async () => {
		const { presetId, ...settings } = modified;
		mockApi(
			routes([
				snapshot("g2", modified, { previousGenerationId: "g1" }),
				snapshot("g1", settings),
			]),
		);
		await renderApp("/generations/g2");
		await openDiff();
		// Leaves the preset chosen by default for the previous reply.
		await screen.findByText(/Compared with the current values/);
		await userEvent.click(compareWith());
		await userEvent.click(
			await screen.findByRole("option", { name: "Previous reply" }),
		);
		await screen.findByText(/Compared with the settings of the/);

		await userEvent.click(screen.getByRole("tab", { name: "Overview" }));
		const overview = within(screen.getByRole("tabpanel"));
		const preset = overview.getByText("Preset", {
			selector: "dt",
		}).nextElementSibling;
		if (!(preset instanceof HTMLElement)) throw new Error("no preset field");
		await waitFor(() => expect(preset).toHaveTextContent("Modified"));
		expect(preset).toHaveTextContent("Preset One");
		await userEvent.click(
			within(preset).getByRole("button", { name: "View diff" }),
		);
		expect(screen.getByRole("tab", { name: "Diff" })).toHaveAttribute(
			"aria-selected",
			"true",
		);
		expect(compareWith()).toHaveTextContent("Preset");
		expect(
			await screen.findByText(/Compared with the current values/),
		).toBeInTheDocument();
	});

	it("has no Modified mark when the settings match the preset", async () => {
		mockApi(routes([snapshot("g1", { ...presetSettings, presetId: "p1" })]));
		await renderApp("/generations/g1");
		const overview = within(await screen.findByRole("tabpanel"));
		const preset = overview.getByText("Preset", {
			selector: "dt",
		}).nextElementSibling;
		await waitFor(() => expect(preset?.textContent).toBe("Preset One"));
		expect(overview.queryByText("Modified")).toBeNull();
		expect(overview.queryByRole("button", { name: "View diff" })).toBeNull();
	});
});
