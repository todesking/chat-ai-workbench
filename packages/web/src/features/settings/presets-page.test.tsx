import type { Preset } from "@caw/shared";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	type ApiRoute,
	chooseModel,
	deferred,
	mockApi,
	Reply,
	renderApp,
	shownToasts,
} from "../../test-utils.tsx";

const PRESETS: Preset[] = [
	{
		id: "a",
		name: "Fast",
		settings: { provider: "p", model: "small", params: { temperature: 0.2 } },
	},
	{
		id: "b",
		name: "Smart",
		settings: {
			provider: "p",
			model: "large",
			system: "Be thorough.",
			compactThreshold: 5000,
		},
	},
];

type AppSettings = {
	defaultPresetId: string | null;
	titleGeneration: { presetId?: string } | null;
	ui: { submitKey: string };
};

function presetApi(
	app: AppSettings = {
		defaultPresetId: "a",
		titleGeneration: null,
		ui: { submitKey: "mod+enter" },
	},
	extra: ApiRoute[] = [],
	// Error responses for the first requests, one each.
	failures: { delete?: Reply[]; patchApp?: Reply[] } = {},
) {
	let presets = structuredClone(PRESETS);
	let settings = structuredClone(app);
	return mockApi([
		[
			"GET",
			/^\/api\/providers$/,
			() => [{ id: "p", name: null, type: "openai" }],
		],
		[
			"GET",
			/^\/api\/providers\/p\/models$/,
			() => ({ models: [{ id: "small", manual: false }] }),
		],
		["GET", /^\/api\/presets$/, () => presets],
		[
			"POST",
			/^\/api\/presets$/,
			({ body }) => {
				const preset = { id: "new", ...Object(body) };
				presets = [...presets, preset];
				return preset;
			},
		],
		[
			"PATCH",
			/^\/api\/presets\/([^/]+)$/,
			({ params, body }) => {
				presets = presets.map((p) =>
					p.id === params[0] ? { ...p, ...Object(body) } : p,
				);
				return presets.find((p) => p.id === params[0]);
			},
		],
		[
			"DELETE",
			/^\/api\/presets\/([^/]+)$/,
			({ params }) => {
				const failure = failures.delete?.shift();
				if (failure !== undefined) return failure;
				presets = presets.filter((p) => p.id !== params[0]);
				return undefined;
			},
		],
		["GET", /^\/api\/config\/app$/, () => settings],
		[
			"PATCH",
			/^\/api\/config\/app$/,
			({ body }) => {
				const failure = failures.patchApp?.shift();
				if (failure !== undefined) return failure;
				const patch = Object(body);
				settings = { ...settings };
				if ("defaultPresetId" in patch) {
					settings.defaultPresetId = patch.defaultPresetId;
				}
				if ("titleGeneration" in patch) {
					settings.titleGeneration = patch.titleGeneration;
				}
				return settings;
			},
		],
		...extra,
	]);
}

function changes(api: ReturnType<typeof mockApi>) {
	return api.requests
		.filter((r) => r.method !== "GET")
		.map((r) => [r.method, r.path, r.body]);
}

async function chooseOption(trigger: HTMLElement, name: string) {
	await userEvent.click(trigger);
	await userEvent.click(await screen.findByRole("option", { name }));
}

async function item(name: string) {
	return within(await screen.findByRole("listitem", { name }));
}

describe("presets page", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		// Else the next test's page shows them.
		toast.dismiss();
	});

	it("chooses the default and the title generation presets", async () => {
		const api = presetApi();
		await renderApp("/settings/presets");
		const fast = await item("Fast");
		expect(fast.getByText("Default")).toBeInTheDocument();
		expect(fast.getByText("p · small")).toBeInTheDocument();

		const defaults = within(screen.getByRole("region", { name: "Defaults" }));
		const defaultSelect = defaults.getByRole("combobox", {
			name: "Default preset",
		});
		expect(defaultSelect).toHaveTextContent("Fast");
		await chooseOption(defaultSelect, "Smart");
		expect(await (await item("Smart")).findByText("Default")).toBeVisible();

		const titleSelect = defaults.getByRole("combobox", {
			name: "Title generation preset",
		});
		expect(titleSelect).toHaveTextContent("Same model as the reply");
		await chooseOption(titleSelect, "Fast");
		expect(await (await item("Fast")).findByText("Titles")).toBeVisible();

		await chooseOption(defaultSelect, "None");
		await waitFor(() => expect(defaultSelect).toHaveTextContent("None"));
		await chooseOption(titleSelect, "Same model as the reply");
		await waitFor(() =>
			expect(titleSelect).toHaveTextContent("Same model as the reply"),
		);

		expect(changes(api)).toEqual([
			["PATCH", "/api/config/app", { defaultPresetId: "b" }],
			["PATCH", "/api/config/app", { titleGeneration: { presetId: "a" } }],
			["PATCH", "/api/config/app", { defaultPresetId: null }],
			["PATCH", "/api/config/app", { titleGeneration: null }],
		]);
	});

	it.each([
		{
			field: "Default preset",
			option: "Smart",
			told: "Could not change the default preset",
		},
		{
			field: "Default preset",
			option: "None",
			told: "Could not change the default preset",
		},
		{
			field: "Title generation preset",
			option: "Fast",
			told: "Could not change the title generation preset",
		},
	])(
		"tells when the $field cannot be set to $option",
		async ({ field, option, told }) => {
			presetApi(undefined, [], {
				patchApp: [
					new Reply(500, { error: { code: "internal", message: "Disk full" } }),
				],
			});
			await renderApp("/settings/presets");
			await chooseOption(
				await screen.findByRole("combobox", { name: field }),
				option,
			);
			await waitFor(() => expect(shownToasts()).toEqual([[told, "Disk full"]]));
		},
	);

	it("creates a preset with the settings editor", async () => {
		const api = presetApi();
		await renderApp("/settings/presets");
		await userEvent.click(
			await screen.findByRole("button", { name: "Add preset" }),
		);
		const dialog = within(await screen.findByRole("dialog"));
		// The editor has no preset field here.
		expect(dialog.queryByLabelText("Preset")).toBeNull();
		await userEvent.click(dialog.getByRole("button", { name: "Save" }));
		expect(dialog.getByLabelText("Name")).toHaveAttribute(
			"aria-invalid",
			"true",
		);
		expect(dialog.getByLabelText("Model")).toHaveAttribute(
			"aria-invalid",
			"true",
		);

		await userEvent.type(dialog.getByLabelText("Name"), "Creative");
		expect(
			dialog.getByRole("combobox", { name: "Provider" }),
		).toHaveTextContent("p");
		await chooseModel(dialog.getByLabelText("Model"), "small");
		await userEvent.type(dialog.getByLabelText("Temperature"), "1.2");
		await userEvent.click(dialog.getByRole("button", { name: "Save" }));

		expect(
			await screen.findByRole("listitem", { name: "Creative" }),
		).toBeVisible();
		expect(changes(api)).toEqual([
			[
				"POST",
				"/api/presets",
				{
					name: "Creative",
					settings: {
						provider: "p",
						model: "small",
						params: { temperature: 1.2 },
					},
				},
			],
		]);
	});

	it("replaces the settings of an edited preset, keeping those not edited", async () => {
		const api = presetApi();
		await renderApp("/settings/presets");
		await userEvent.click(
			(await item("Smart")).getByRole("button", { name: "Edit" }),
		);
		const dialog = within(await screen.findByRole("dialog"));
		expect(dialog.getByLabelText("Name")).toHaveValue("Smart");
		expect(dialog.getByLabelText("System prompt")).toHaveValue("Be thorough.");
		await userEvent.clear(dialog.getByLabelText("System prompt"));
		await userEvent.type(dialog.getByLabelText("Seed"), "3");
		await userEvent.click(dialog.getByRole("button", { name: "Save" }));
		await waitFor(() =>
			expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
		);
		expect(changes(api)).toEqual([
			[
				"PATCH",
				"/api/presets/b",
				{
					name: "Smart",
					settings: {
						provider: "p",
						model: "large",
						params: { seed: 3 },
						compactThreshold: 5000,
					},
				},
			],
		]);
	});

	const failure = () =>
		new Reply(500, { error: { code: "internal_error", message: "Boom" } });

	async function openDelete(name: string) {
		await userEvent.click(
			(await item(name)).getByRole("button", { name: "Delete" }),
		);
		return within(await screen.findByRole("dialog"));
	}

	async function confirmDelete(dialog: ReturnType<typeof within>) {
		await userEvent.click(dialog.getByRole("button", { name: "Delete" }));
	}

	const gone = (name: string) =>
		waitFor(() => {
			expect(screen.queryByRole("dialog")).toBeNull();
			expect(screen.queryByRole("listitem", { name })).toBeNull();
		});

	const usedByBoth: AppSettings = {
		defaultPresetId: "a",
		titleGeneration: { presetId: "a" },
		ui: { submitKey: "mod+enter" },
	};

	const clearBoth = [
		"PATCH",
		"/api/config/app",
		{ defaultPresetId: null, titleGeneration: null },
	];
	const deleteFast = ["DELETE", "/api/presets/a", undefined];

	it("clears the defaults referring to a preset before deleting it", async () => {
		const api = presetApi(usedByBoth);
		await renderApp("/settings/presets");
		const dialog = await openDelete("Fast");
		expect(dialog.getByText(/in use as a default/)).toBeInTheDocument();
		await confirmDelete(dialog);
		await gone("Fast");
		expect(changes(api)).toEqual([clearBoth, deleteFast]);
		expect(
			screen.getByRole("combobox", { name: "Default preset" }),
		).toHaveTextContent("None");
	});

	it("keeps the preset when clearing the defaults fails", async () => {
		const api = presetApi(usedByBoth, [], { patchApp: [failure()] });
		await renderApp("/settings/presets");
		const dialog = await openDelete("Fast");
		await confirmDelete(dialog);
		expect(await dialog.findByRole("alert")).toHaveTextContent("Boom");
		expect(changes(api)).toEqual([clearBoth]);
	});

	it("deletes on retry without clearing the defaults again", async () => {
		const api = presetApi(usedByBoth, [], { delete: [failure()] });
		await renderApp("/settings/presets");
		const dialog = await openDelete("Fast");
		await confirmDelete(dialog);
		expect(await dialog.findByRole("alert")).toHaveTextContent("Boom");
		await confirmDelete(dialog);
		await gone("Fast");
		expect(changes(api)).toEqual([clearBoth, deleteFast, deleteFast]);
	});

	it("treats a preset that is already deleted as deleted", async () => {
		const notFound = new Reply(404, {
			error: { code: "not_found", message: "preset a not found" },
		});
		const api = presetApi(usedByBoth, [], { delete: [notFound] });
		await renderApp("/settings/presets");
		const dialog = await openDelete("Fast");
		const listed = () =>
			api.requests.filter(
				(r) => r.method === "GET" && r.path === "/api/presets",
			).length;
		const before = listed();
		await confirmDelete(dialog);
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(listed()).toBeGreaterThan(before);
	});

	describe("a dialog opened after another whose response is late", () => {
		// `respond` lets the change of "Fast" through, and waits for the list
		// without that name.
		async function holdChanges() {
			const held = deferred();
			let presets = PRESETS;
			presetApi(undefined, [
				["GET", /^\/api\/presets$/, () => presets],
				[
					"DELETE",
					/^\/api\/presets\/a$/,
					async () => {
						await held.promise;
						presets = presets.filter((p) => p.id !== "a");
						return undefined;
					},
				],
				[
					"PATCH",
					/^\/api\/presets\/a$/,
					async () => {
						await held.promise;
						presets = presets.map((p) =>
							p.id === "a" ? { ...p, name: "Faster" } : p,
						);
						return presets[0];
					},
				],
			]);
			await renderApp("/settings/presets");
			return async () => {
				held.resolve();
				await waitFor(() =>
					expect(
						// Behind the dialog.
						screen.queryByRole("listitem", { name: "Fast", hidden: true }),
					).toBeNull(),
				);
			};
		}

		async function closeWithEscape() {
			await userEvent.keyboard("{Escape}");
			expect(screen.queryByRole("dialog")).toBeNull();
		}

		async function openEdit(name: string) {
			await userEvent.click(
				(await item(name)).getByRole("button", { name: "Edit" }),
			);
			return within(await screen.findByRole("dialog"));
		}

		it("stays when deleting", async () => {
			const respond = await holdChanges();
			await confirmDelete(await openDelete("Fast"));
			await closeWithEscape();
			await openDelete("Smart");
			await respond();
			expect(
				screen.getByRole("dialog", { name: "Delete Smart?" }),
			).toBeInTheDocument();
		});

		it("stays with what was typed when editing", async () => {
			const respond = await holdChanges();
			const late = await openEdit("Fast");
			await userEvent.type(late.getByLabelText("Name"), "er{Enter}");
			await closeWithEscape();
			const name = (await openEdit("Smart")).getByLabelText("Name");
			await userEvent.type(name, "er");
			await respond();
			expect(name).toBeInTheDocument();
			expect(name).toHaveValue("Smarter");
		});
	});

	it.each([
		{
			operation: "adding",
			open: () => screen.findByRole("button", { name: "Add preset" }),
			submit: async (dialog: HTMLElement) => {
				await userEvent.type(
					within(dialog).getByLabelText("Name"),
					" Careful ",
				);
				await chooseModel(
					within(dialog).getByRole("combobox", { name: "Model" }),
					"small",
				);
				await userEvent.click(
					within(dialog).getByRole("button", { name: "Save" }),
				);
			},
			told: 'Could not add the preset "Careful"',
		},
		{
			operation: "saving",
			open: async () =>
				(await item("Fast")).getByRole("button", { name: "Edit" }),
			submit: async (dialog: HTMLElement) => {
				await userEvent.type(
					within(dialog).getByLabelText("Name"),
					"er{Enter}",
				);
			},
			told: 'Could not save the preset "Fast"',
		},
		{
			operation: "deleting",
			open: async () =>
				(await item("Smart")).getByRole("button", { name: "Delete" }),
			submit: async (dialog: HTMLElement) => {
				await userEvent.click(
					within(dialog).getByRole("button", { name: "Delete" }),
				);
			},
			told: 'Could not delete the preset "Smart"',
		},
	])(
		"tells of a failure of $operation a preset after the dialog was closed",
		async ({ open, submit, told }) => {
			const held = deferred();
			const refuse = async () => {
				await held.promise;
				return new Reply(500, {
					error: { code: "internal", message: "Disk full" },
				});
			};
			presetApi(undefined, [
				["POST", /^\/api\/presets$/, refuse],
				["PATCH", /^\/api\/presets\/a$/, refuse],
				["DELETE", /^\/api\/presets\/b$/, refuse],
			]);
			await renderApp("/settings/presets");
			await userEvent.click(await open());
			await submit(await screen.findByRole("dialog"));
			await userEvent.keyboard("{Escape}");
			expect(screen.queryByRole("dialog")).toBeNull();
			held.resolve();
			await waitFor(() => expect(shownToasts()).toEqual([[told, "Disk full"]]));
		},
	);

	it("leaves the settings alone when deleting a preset not in use", async () => {
		const api = presetApi();
		await renderApp("/settings/presets");
		await confirmDelete(await openDelete("Smart"));
		await gone("Smart");
		expect(changes(api)).toEqual([["DELETE", "/api/presets/b", undefined]]);
	});
});
