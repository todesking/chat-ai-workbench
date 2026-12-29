import {
	type GenerationSettings,
	type JsonObject,
	REASONING_LEVELS,
} from "@caw/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createQueryClient } from "../../api/query-client.ts";
import { chooseModel, deferred, mockApi, Reply } from "../../test-utils.tsx";
import {
	GenerationSettingsEditor,
	useSettingsDraft,
} from "./generation-settings-editor.tsx";
import type { SettingsResult } from "./read-settings-form.ts";
import { formFromSettings } from "./settings-form.ts";
import { settingsPatch } from "./settings-patch.ts";

function Harness({
	original,
	onResult,
}: {
	original: GenerationSettings;
	onResult: (result: SettingsResult) => void;
}) {
	const { form, setForm, result } = useSettingsDraft(original);
	onResult(result);
	return (
		<GenerationSettingsEditor
			form={form}
			errors={result.ok ? {} : result.errors}
			onChange={setForm}
		/>
	);
}

function renderEditor(original: GenerationSettings) {
	const results: SettingsResult[] = [];
	render(
		<QueryClientProvider client={createQueryClient()}>
			<Harness original={original} onResult={(r) => results.push(r)} />
		</QueryClientProvider>,
	);
	return () => results.at(-1);
}

function optionNames(): string[] {
	return within(screen.getByRole("listbox"))
		.getAllByRole("option")
		.map((option) => option.textContent ?? "");
}

describe("GenerationSettingsEditor", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("offers the manual models when the provider's model list fails", async () => {
		mockApi([
			[
				"GET",
				/^\/api\/providers$/,
				() => [{ id: "p", name: null, type: "openai" }],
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
								models: [{ id: "manual-1", manual: true }],
							},
						},
					}),
			],
		]);
		renderEditor({ provider: "p", model: "manual-1" });
		expect(
			await screen.findByText("Could not list the models: Unauthorized"),
		).toBeInTheDocument();
		await userEvent.click(screen.getByRole("combobox", { name: "Model" }));
		expect(optionNames()).toEqual(["Clear the model", "manual-1"]);
		// Without presets there is no preset field (as in the preset editor).
		expect(screen.queryByLabelText("Preset")).toBeNull();
	});

	it("shows the providers by their display names", async () => {
		mockApi([
			[
				"GET",
				/^\/api\/providers$/,
				() => [
					{ id: "work", name: "OpenAI", type: "openai" },
					{ id: "home", name: "OpenAI", type: "openai" },
					{ id: "claude", name: "Claude", type: "anthropic" },
					{ id: "plain", name: null, type: "google" },
				],
			],
			["GET", /^\/api\/providers\/[^/]+\/models$/, () => ({ models: [] })],
		]);
		const latest = renderEditor({ provider: "gone", model: "m" });
		const provider = screen.getByRole("combobox", { name: "Provider" });
		await waitFor(() =>
			expect(
				screen.getByText("This provider is not configured"),
			).toBeInTheDocument(),
		);
		expect(provider).toHaveTextContent("gone");
		await userEvent.click(provider);
		expect(optionNames()).toEqual([
			"OpenAI (work)",
			"OpenAI (home)",
			"Claude",
			"plain",
			"gone",
		]);
		await userEvent.click(screen.getByRole("option", { name: "Claude" }));
		expect(provider).toHaveTextContent("Claude");
		expect(latest()).toMatchObject({
			ok: false,
			errors: { model: expect.any(String) },
		});
	});

	it("describes the system prompt by its error", () => {
		mockApi([["GET", /^\/api\/providers$/, () => []]]);
		render(
			<QueryClientProvider client={createQueryClient()}>
				<GenerationSettingsEditor
					form={formFromSettings({ provider: "", model: "" })}
					errors={{ system: "Too long" }}
					onChange={() => {}}
				/>
			</QueryClientProvider>,
		);
		const system = screen.getByLabelText("System prompt");
		expect(system).toBeInvalid();
		expect(system).toHaveAccessibleDescription("Too long");
	});

	describe("model", () => {
		const models = [
			{ id: "gpt-5.6", displayName: "GPT-5.6", manual: false },
			{ id: "gpt-5.6-mini", displayName: "GPT-5.6 Mini", manual: false },
			{ id: "o9", manual: false },
		];
		const routes = () =>
			mockApi([
				[
					"GET",
					/^\/api\/providers$/,
					() => [{ id: "p", name: null, type: "openai" }],
				],
				["GET", /^\/api\/providers\/p\/models$/, () => ({ models })],
			]);
		const settings = (latest: () => SettingsResult | undefined) => {
			const result = latest();
			if (result?.ok !== true) throw new Error("invalid");
			return result.settings;
		};
		const field = () => screen.getByLabelText("Model");
		const search = () =>
			screen.getByRole("combobox", { name: "Search models" });

		it("lists every model when opened with a value", async () => {
			routes();
			renderEditor({ provider: "p", model: "gpt-5.6-mini" });
			await waitFor(() =>
				expect(field()).toHaveTextContent("gpt-5.6-mini GPT-5.6 Mini"),
			);
			const scrolled = vi.spyOn(Element.prototype, "scrollIntoView");
			await userEvent.click(field());
			expect(field()).toHaveAttribute("aria-expanded", "true");
			expect(search()).toHaveValue("");
			// The display name that only repeats the id is not shown.
			expect(optionNames()).toEqual([
				"Clear the model",
				"gpt-5.6",
				"gpt-5.6-mini GPT-5.6 Mini",
				"o9",
			]);
			// The current model is checked, highlighted and scrolled into view.
			const current = screen.getByRole("option", {
				name: "gpt-5.6-mini GPT-5.6 Mini",
			});
			expect(current).toHaveAttribute("data-checked", "true");
			expect(current).toHaveAttribute("aria-selected", "true");
			expect(scrolled.mock.contexts).toContain(current);
			scrolled.mockRestore();
			expect(screen.getByRole("option", { name: "o9" })).toHaveAttribute(
				"data-checked",
				"false",
			);
		});

		it("filters the list and sets the chosen model", async () => {
			routes();
			const latest = renderEditor({ provider: "p", model: "o9" });
			await userEvent.click(field());
			await userEvent.type(search(), "GPT mini");
			expect(optionNames()).toEqual([
				'Use "GPT mini"',
				"Clear the model",
				"gpt-5.6-mini GPT-5.6 Mini",
			]);

			await userEvent.click(
				screen.getByRole("option", { name: "gpt-5.6-mini GPT-5.6 Mini" }),
			);
			expect(screen.queryByRole("listbox")).toBeNull();
			expect(field()).toHaveFocus();
			expect(field()).toHaveTextContent("gpt-5.6-mini");
			expect(settings(latest)).toEqual({
				provider: "p",
				model: "gpt-5.6-mini",
			});
		});

		it("chooses with the keyboard", async () => {
			routes();
			const latest = renderEditor({ provider: "p", model: "o9" });
			field().focus();
			await userEvent.keyboard("{ArrowDown}");
			expect(search()).toHaveFocus();
			// The first item is "Use "mini"", then "Clear the model".
			await userEvent.keyboard("mini{ArrowDown}{ArrowDown}{Enter}");
			expect(screen.queryByRole("listbox")).toBeNull();
			expect(field()).toHaveFocus();
			expect(settings(latest)).toEqual({
				provider: "p",
				model: "gpt-5.6-mini",
			});

			await userEvent.keyboard("{Enter}");
			expect(search()).toHaveFocus();
			await userEvent.keyboard("{Escape}");
			expect(screen.queryByRole("listbox")).toBeNull();
			expect(settings(latest)).toEqual({
				provider: "p",
				model: "gpt-5.6-mini",
			});
		});

		it("leaves text editing keys to the search box", async () => {
			routes();
			renderEditor({ provider: "p", model: "gpt-5.6-mini" });
			await userEvent.click(field());
			const selected = () =>
				screen.getByRole("option", { selected: true }).textContent;
			const before = selected();
			const press = (init: KeyboardEventInit) => {
				const event = new KeyboardEvent("keydown", {
					bubbles: true,
					cancelable: true,
					...init,
				});
				search().dispatchEvent(event);
				return event;
			};
			for (const init of [
				{ key: "Home" },
				{ key: "End" },
				{ key: "Home", shiftKey: true },
				{ key: "k", ctrlKey: true },
				{ key: "j", ctrlKey: true },
			]) {
				expect(press(init).defaultPrevented).toBe(false);
				expect(selected()).toBe(before);
			}

			await userEvent.keyboard("{Control>}n{/Control}");
			expect(selected()).toBe("o9");
			await userEvent.keyboard("{Control>}p{/Control}");
			expect(selected()).toBe(before);
			await userEvent.keyboard("{ArrowDown}");
			expect(selected()).toBe("o9");
			await userEvent.keyboard("{ArrowUp}");
			expect(selected()).toBe(before);
		});

		it("uses a name that is not in the list", async () => {
			routes();
			const latest = renderEditor({ provider: "p", model: "o9" });
			await userEvent.click(field());
			await userEvent.type(search(), "gpt-5.6");
			// An exact id match offers no "Use" item.
			expect(screen.queryByRole("option", { name: /^Use/ })).toBeNull();

			await userEvent.type(search(), "-custom ");
			expect(optionNames()).toEqual([
				'Use "gpt-5.6-custom"',
				"Clear the model",
			]);
			await userEvent.click(
				screen.getByRole("option", { name: 'Use "gpt-5.6-custom"' }),
			);
			expect(screen.queryByRole("listbox")).toBeNull();
			expect(field()).toHaveTextContent("gpt-5.6-custom");
			expect(settings(latest)).toEqual({
				provider: "p",
				model: "gpt-5.6-custom",
			});

			// A value outside the list is still shown when reopened.
			await userEvent.click(field());
			expect(field()).toHaveTextContent("gpt-5.6-custom");
		});

		it("clears the model", async () => {
			routes();
			const latest = renderEditor({ provider: "p", model: "o9" });
			await userEvent.click(field());
			await userEvent.click(
				screen.getByRole("option", { name: "Clear the model" }),
			);
			expect(field()).toHaveTextContent("Choose a model");
			expect(field()).toHaveAttribute("aria-invalid", "true");
			expect(latest()).toEqual({ ok: false, errors: { model: "Required" } });

			// With no value there is nothing to clear.
			await userEvent.click(field());
			expect(
				screen.queryByRole("option", { name: "Clear the model" }),
			).toBeNull();
		});
	});

	it("reports field errors and the edited settings", async () => {
		mockApi([
			["GET", /^\/api\/providers$/, () => []],
			["GET", /^\/api\/providers\/p\/models$/, () => ({ models: [] })],
		]);
		const latest = renderEditor({ provider: "p", model: "m" });
		expect(latest()).toEqual({
			ok: true,
			settings: { provider: "p", model: "m" },
		});

		await userEvent.type(screen.getByLabelText("Max output tokens"), "0");
		expect(screen.getByLabelText("Max output tokens")).toHaveAttribute(
			"aria-invalid",
			"true",
		);
		expect(latest()?.ok).toBe(false);

		await userEvent.clear(screen.getByLabelText("Max output tokens"));
		await userEvent.type(screen.getByLabelText("Seed"), "7");
		await waitFor(() =>
			expect(latest()).toMatchObject({
				ok: true,
				settings: { provider: "p", model: "m", params: { seed: 7 } },
			}),
		);
	});

	describe("with the parameters the provider takes", () => {
		const routes = (supportedParams?: string[]) =>
			mockApi([
				[
					"GET",
					/^\/api\/providers$/,
					() => [{ id: "p", name: "Named", type: "chatgpt", supportedParams }],
				],
				["GET", /^\/api\/providers\/p\/models$/, () => ({ models: [] })],
			]);

		it("hides the others and lets those that are set be cleared", async () => {
			routes(["reasoning"]);
			const latest = renderEditor({
				provider: "p",
				model: "m",
				params: { temperature: 0.5, stopSequences: ["END"] },
			});
			await waitFor(() => expect(screen.queryByLabelText("Top P")).toBeNull());
			expect(screen.getByLabelText("Reasoning")).toBeInTheDocument();
			expect(screen.getAllByText("Not sent to this provider")).toHaveLength(2);
			expect(latest()).toMatchObject({
				ok: true,
				settings: { params: { temperature: 0.5, stopSequences: ["END"] } },
			});

			await userEvent.clear(screen.getByLabelText("Temperature"));
			expect(screen.queryByLabelText("Temperature")).toBeNull();
			await userEvent.clear(screen.getByLabelText("Stop sequences"));
			expect(screen.queryByLabelText("Stop sequences")).toBeNull();
			expect(screen.queryByText("Not sent to this provider")).toBeNull();
			expect(latest()).toEqual({
				ok: true,
				settings: { provider: "p", model: "m" },
			});
		});

		it("shows all of them when the provider does not tell", async () => {
			routes();
			renderEditor({ provider: "p", model: "m" });
			await waitFor(() =>
				expect(
					screen.getByRole("combobox", { name: "Provider" }),
				).toHaveTextContent("Named"),
			);
			for (const label of [
				"Temperature",
				"Top P",
				"Top K",
				"Max output tokens",
				"Seed",
				"Presence penalty",
				"Frequency penalty",
				"Reasoning",
				"Stop sequences",
			]) {
				expect(screen.getByLabelText(label)).toBeInTheDocument();
			}
		});
	});

	it.each(["openai", "anthropic"])(
		"edits the threshold for leaving out tool results (%s)",
		async (type) => {
			mockApi([
				["GET", /^\/api\/providers$/, () => [{ id: "p", name: "Named", type }]],
				["GET", /^\/api\/providers\/[^/]+\/models$/, () => ({ models: [] })],
			]);
			const latest = renderEditor({ provider: "p", model: "m" });
			await waitFor(() =>
				expect(
					screen.getByRole("combobox", { name: "Provider" }),
				).toHaveTextContent("Named"),
			);
			const field = screen.getByLabelText(
				"Leave out old tool results above (tokens)",
			);
			await userEvent.type(field, "0");
			expect(field).toHaveAttribute("aria-invalid", "true");
			expect(latest()?.ok).toBe(false);
			await userEvent.clear(field);
			await userEvent.type(field, "90000");
			await waitFor(() =>
				expect(latest()).toEqual({
					ok: true,
					settings: {
						provider: "p",
						model: "m",
						elideToolResultsThreshold: 90_000,
					},
				}),
			);
			await userEvent.clear(field);
			await waitFor(() =>
				expect(latest()).toEqual({
					ok: true,
					settings: { provider: "p", model: "m" },
				}),
			);
		},
	);

	describe("with a threshold for compacting the history", () => {
		const LABEL = "Compact history above (tokens)";
		const UNUSED = "Not used by this provider";
		const LOW = /Below 20,000/;
		const routes = (providers: () => unknown) =>
			mockApi([
				["GET", /^\/api\/providers$/, providers],
				["GET", /^\/api\/providers\/[^/]+\/models$/, () => ({ models: [] })],
			]);
		const providers = [
			{ id: "p", name: "Named", type: "openai", supportsCompaction: true },
			{ id: "other", name: "Other", type: "anthropic" },
		];
		const chooseProvider = async (name: string) => {
			await userEvent.click(screen.getByRole("combobox", { name: "Provider" }));
			await userEvent.click(await screen.findByRole("option", { name }));
		};
		const providersShown = () =>
			waitFor(() =>
				expect(
					screen.getByRole("combobox", { name: "Provider" }),
				).toHaveTextContent(/Named|Other/),
			);

		it("edits it", async () => {
			routes(() => providers);
			const latest = renderEditor({ provider: "p", model: "m" });
			await providersShown();
			const field = screen.getByLabelText(LABEL);
			expect(screen.getByText(/loses its details/)).toBeInTheDocument();
			await userEvent.type(field, "0");
			expect(field).toHaveAttribute("aria-invalid", "true");
			expect(latest()?.ok).toBe(false);
			await userEvent.clear(field);
			await userEvent.type(field, "5000");
			await waitFor(() =>
				expect(latest()).toEqual({
					ok: true,
					settings: { provider: "p", model: "m", compactThreshold: 5000 },
				}),
			);
			await userEvent.clear(field);
			await waitFor(() =>
				expect(latest()).toEqual({
					ok: true,
					settings: { provider: "p", model: "m" },
				}),
			);
		});

		it("warns of a low value without rejecting it", async () => {
			routes(() => providers);
			const latest = renderEditor({ provider: "p", model: "m" });
			await providersShown();
			const field = screen.getByLabelText(LABEL);
			expect(screen.queryByText(LOW)).toBeNull();
			await userEvent.type(field, "5000");
			expect(screen.getByText(LOW).closest("p")).toHaveTextContent(
				/never compact\. Below 20,000,/,
			);
			await waitFor(() =>
				expect(latest()).toEqual({
					ok: true,
					settings: { provider: "p", model: "m", compactThreshold: 5000 },
				}),
			);
			await userEvent.clear(field);
			await userEvent.type(field, "20000");
			expect(screen.queryByText(LOW)).toBeNull();
		});

		it("does not warn of a low value that the provider does not use", async () => {
			routes(() => providers);
			renderEditor({ provider: "other", model: "m", compactThreshold: 5000 });
			expect(await screen.findByText(UNUSED)).toBeInTheDocument();
			expect(screen.queryByText(LOW)).toBeNull();
		});

		it("has no field for a provider that does not compact", async () => {
			routes(() => providers);
			renderEditor({ provider: "other", model: "m" });
			await waitFor(() => expect(screen.queryByLabelText(LABEL)).toBeNull());
			await chooseProvider("Named");
			expect(screen.getByLabelText(LABEL)).toBeInTheDocument();
		});

		it("keeps a value that the chosen provider does not use until it is cleared", async () => {
			routes(() => providers);
			const latest = renderEditor({
				provider: "p",
				model: "m",
				compactThreshold: 5000,
			});
			await providersShown();
			expect(screen.queryByText(UNUSED)).toBeNull();
			await chooseProvider("Other");
			expect(screen.getByText(UNUSED)).toBeInTheDocument();
			expect(screen.getByLabelText(LABEL)).toHaveValue("5000");
			await chooseModel(screen.getByLabelText("Model"), "n");
			await waitFor(() =>
				expect(latest()).toEqual({
					ok: true,
					settings: { provider: "other", model: "n", compactThreshold: 5000 },
				}),
			);
			await userEvent.clear(screen.getByLabelText(LABEL));
			expect(screen.queryByLabelText(LABEL)).toBeNull();
		});

		it("does not tell that it is not used before the providers are known", async () => {
			const loading = deferred();
			routes(async () => {
				await loading.promise;
				return providers;
			});
			renderEditor({ provider: "other", model: "m", compactThreshold: 5000 });
			expect(screen.getByLabelText(LABEL)).toHaveValue("5000");
			expect(screen.queryByText(UNUSED)).toBeNull();
			loading.resolve();
			expect(await screen.findByText(UNUSED)).toBeInTheDocument();
		});

		it("does not tell that it is not used when the providers cannot be loaded", async () => {
			const api = routes(
				() => new Reply(500, { error: { code: "internal", message: "No" } }),
			);
			renderEditor({ provider: "other", model: "m", compactThreshold: 5000 });
			await waitFor(() =>
				expect(api.requests.map(({ path }) => path)).toContain(
					"/api/providers",
				),
			);
			expect(screen.getByLabelText(LABEL)).toHaveValue("5000");
			expect(screen.queryByText(UNUSED)).toBeNull();
		});
	});

	describe("with the options the provider declares", () => {
		const options = {
			namespace: "openai",
			schema: {
				type: "object",
				properties: {
					verbosity: {
						type: "string",
						enum: ["low", "high"],
						description: "How detailed the reply is",
					},
				},
			},
		};
		const routes = () =>
			mockApi([
				[
					"GET",
					/^\/api\/providers$/,
					() => [
						{ id: "plan", name: null, type: "chatgpt", options },
						{ id: "other", name: null, type: "openai" },
					],
				],
				["GET", /^\/api\/providers\/[^/]+\/models$/, () => ({ models: [] })],
			]);
		const group = () =>
			screen.queryByRole("group", { name: "Options of the provider" });
		const json = () => screen.getByLabelText("Provider options");
		const choose = async (field: string, option: string) => {
			await userEvent.click(screen.getByRole("combobox", { name: field }));
			await userEvent.click(
				await screen.findByRole("option", { name: option }),
			);
		};

		it("edits them in fields and the rest as JSON", async () => {
			routes();
			const original: GenerationSettings = {
				provider: "plan",
				model: "m",
				providerOptions: { openai: { verbosity: "low", user: "me" } },
			};
			const latest = renderEditor(original);
			const field = await screen.findByRole("combobox", { name: "verbosity" });
			expect(field).toHaveTextContent("low");
			expect(screen.getByText("How detailed the reply is")).toBeInTheDocument();
			expect(json()).toHaveValue('{\n  "openai": {\n    "user": "me"\n  }\n}');
			expect(latest()).toEqual({ ok: true, settings: original });

			await choose("verbosity", "high");
			expect(latest()).toMatchObject({
				settings: {
					providerOptions: { openai: { verbosity: "high", user: "me" } },
				},
			});
			await userEvent.clear(json());
			await userEvent.type(json(), '{{"openai": {{"verbosity": "low"}}');
			expect(json()).toHaveAccessibleDescription(
				"Set both here and in the fields above: verbosity",
			);
			expect(latest()?.ok).toBe(false);

			await userEvent.clear(json());
			await choose("verbosity", "Not set");
			expect(latest()).toEqual({
				ok: true,
				settings: { provider: "plan", model: "m" },
			});
		});

		it("keeps the values when the provider changes", async () => {
			routes();
			const latest = renderEditor({ provider: "plan", model: "m" });
			await screen.findByRole("combobox", { name: "verbosity" });
			await choose("verbosity", "high");
			await choose("Provider", "other");
			expect(group()).toBeNull();
			expect(json()).toHaveValue(
				'{\n  "openai": {\n    "verbosity": "high"\n  }\n}',
			);

			await choose("Provider", "plan");
			expect(json()).toHaveValue("");
			await userEvent.type(json(), "{{");
			await choose("Provider", "other");
			expect(group()).toHaveTextContent(
				/options of the provider chosen before/,
			);
			expect(json()).toHaveValue("{");
			expect(json()).toBeInvalid();
			await userEvent.type(json(), "}");
			expect(group()).toBeNull();
			expect(json()).toHaveValue(
				'{\n  "openai": {\n    "verbosity": "high"\n  }\n}',
			);
			expect(latest()).toMatchObject({ errors: { model: "Required" } });
		});
	});

	it("edits the reasoning level", async () => {
		mockApi([
			["GET", /^\/api\/providers$/, () => []],
			["GET", /^\/api\/providers\/p\/models$/, () => ({ models: [] })],
		]);
		const original: GenerationSettings = {
			provider: "p",
			model: "m",
			params: { temperature: 0.5, reasoning: "medium" },
		};
		const latest = renderEditor(original);
		const patch = () => {
			const result = latest();
			if (result?.ok !== true) throw new Error("invalid");
			return settingsPatch(original, result.settings);
		};
		const select = screen.getByRole("combobox", { name: "Reasoning" });
		expect(select).toHaveTextContent("Medium");

		await userEvent.click(select);
		await userEvent.click(await screen.findByRole("option", { name: "None" }));
		await waitFor(() => expect(select).toHaveTextContent("None"));
		expect(patch()).toEqual({
			ok: true,
			patch: { params: { reasoning: "none" } },
		});

		await userEvent.click(select);
		await userEvent.click(
			await screen.findByRole("option", { name: "Default" }),
		);
		await waitFor(() => expect(select).toHaveTextContent("Default"));
		expect(patch()).toEqual({
			ok: true,
			patch: { params: { reasoning: null } },
		});
	});

	it("offers the reasoning levels of the chosen model", async () => {
		mockApi([
			["GET", /^\/api\/providers$/, () => []],
			[
				"GET",
				/^\/api\/providers\/p\/models$/,
				() => ({
					models: [
						{ id: "few", manual: false, reasoningLevels: ["none", "low"] },
						{ id: "unknown", manual: true },
					],
				}),
			],
		]);
		const original: GenerationSettings = {
			provider: "p",
			model: "few",
			params: { reasoning: "high" },
		};
		const latest = renderEditor(original);
		const warning = "Not in the model's list of levels";
		expect(await screen.findByText(warning)).toBeInTheDocument();
		const select = screen.getByRole("combobox", { name: "Reasoning" });
		expect(select).toHaveTextContent("High");
		expect(latest()).toEqual({ ok: true, settings: original });

		await userEvent.click(select);
		expect(optionNames()).toEqual([
			"Default",
			"Provider default",
			"None",
			"Low",
			"High",
		]);
		await userEvent.click(screen.getByRole("option", { name: "Low" }));
		expect(screen.queryByText(warning)).toBeNull();
		await userEvent.click(select);
		expect(optionNames()).toEqual([
			"Default",
			"Provider default",
			"None",
			"Low",
		]);
		await userEvent.keyboard("{Escape}");

		// A model without the information, and one typed by hand.
		for (const model of ["unknown", "typed"]) {
			await userEvent.click(screen.getByLabelText("Model"));
			await userEvent.type(
				screen.getByRole("combobox", { name: "Search models" }),
				model,
			);
			await userEvent.click(
				screen.getByRole("option", {
					name: model === "typed" ? 'Use "typed"' : model,
				}),
			);
			await userEvent.click(select);
			expect(optionNames()).toHaveLength(REASONING_LEVELS.length + 1);
			await userEvent.keyboard("{Escape}");
		}
	});

	it("shows Default when no reasoning level is set", () => {
		mockApi([
			["GET", /^\/api\/providers$/, () => []],
			["GET", /^\/api\/providers\/p\/models$/, () => ({ models: [] })],
		]);
		renderEditor({ provider: "p", model: "m" });
		expect(
			screen.getByRole("combobox", { name: "Reasoning" }),
		).toHaveTextContent("Default");
	});

	describe("tools", () => {
		const webFetchSchema = {
			type: "object",
			properties: {
				maxChars: {
					type: "integer",
					default: 100000,
					description: "Upper limit, in characters",
					exclusiveMinimum: 0,
				},
				safe: { type: "boolean", description: "Filter results" },
				mode: { type: "string", enum: ["fast", "slow"] },
			},
			additionalProperties: false,
		};
		const routes = (webFetchDefaults: JsonObject = {}) =>
			mockApi([
				["GET", /^\/api\/providers$/, () => []],
				["GET", /^\/api\/providers\/p\/models$/, () => ({ models: [] })],
				[
					"GET",
					/^\/api\/tools$/,
					() => [
						{
							name: "web_fetch",
							description: "Fetch a web page",
							optionsSchema: webFetchSchema,
							defaults: webFetchDefaults,
						},
						{
							name: "search",
							description: "Search the web",
							optionsSchema: {
								type: "object",
								properties: { sites: { type: "array" } },
							},
							defaults: {},
						},
					],
				],
			]);

		function patchOf(
			original: GenerationSettings,
			latest: () => SettingsResult | undefined,
		) {
			return () => {
				const result = latest();
				if (result?.ok !== true) throw new Error("invalid");
				return settingsPatch(original, result.settings);
			};
		}

		function optionsGroup(name: string) {
			return screen.getByRole("group", { name: `${name} options` });
		}

		it("turns tools on and off and edits their options", async () => {
			routes();
			const original: GenerationSettings = {
				provider: "p",
				model: "m",
				tools: { search: {} },
			};
			const latest = renderEditor(original);
			const patch = patchOf(original, latest);
			const webFetch = await screen.findByRole("switch", { name: "web_fetch" });
			expect(screen.getByText("Fetch a web page")).toBeInTheDocument();
			expect(webFetch).toHaveAttribute("aria-checked", "false");
			expect(screen.getByRole("switch", { name: "search" })).toHaveAttribute(
				"aria-checked",
				"true",
			);
			expect(screen.queryByRole("group", { name: "web_fetch options" })).toBe(
				null,
			);

			await userEvent.click(webFetch);
			const maxChars = within(optionsGroup("web_fetch")).getByLabelText(
				"maxChars",
			);
			expect(maxChars).toHaveValue("");
			expect(maxChars).toHaveAttribute("placeholder", "100000");
			expect(
				screen.getByText("Upper limit, in characters (more than 0)"),
			).toBeInTheDocument();
			expect(patch()).toEqual({
				ok: true,
				patch: { tools: { web_fetch: {} } },
			});

			// The search tool's schema cannot be shown as fields.
			const searchOptions = screen.getByLabelText("search options");
			await userEvent.type(searchOptions, "{{");
			expect(searchOptions).toHaveAttribute("aria-invalid", "true");
			expect(screen.getByText(/^Invalid JSON/)).toBeInTheDocument();
			expect(latest()?.ok).toBe(false);

			await userEvent.clear(searchOptions);
			await userEvent.type(searchOptions, '{{"sites": [["a"]}');
			await waitFor(() =>
				expect(patch()).toEqual({
					ok: true,
					patch: {
						tools: { web_fetch: {}, search: { sites: ["a"] } },
					},
				}),
			);

			await userEvent.click(screen.getByRole("switch", { name: "search" }));
			expect(screen.queryByLabelText("search options")).toBeNull();
			expect(patch()).toEqual({
				ok: true,
				patch: { tools: { web_fetch: {}, search: null } },
			});
		});

		it("puts only the options entered in the form in the patch", async () => {
			routes();
			const original: GenerationSettings = {
				provider: "p",
				model: "m",
				tools: { web_fetch: {} },
			};
			const latest = renderEditor(original);
			const patch = patchOf(original, latest);
			await screen.findByRole("switch", { name: "search" });
			const group = within(optionsGroup("web_fetch"));
			const maxChars = group.getByLabelText("maxChars");

			await userEvent.type(maxChars, "lots");
			expect(maxChars).toHaveAttribute("aria-invalid", "true");
			expect(group.getByText("Enter a number")).toBeInTheDocument();
			expect(latest()?.ok).toBe(false);

			await userEvent.clear(maxChars);
			await userEvent.type(maxChars, "500");
			await waitFor(() =>
				expect(patch()).toEqual({
					ok: true,
					patch: { tools: { web_fetch: { maxChars: 500 } } },
				}),
			);

			const safe = group.getByRole("combobox", { name: "safe" });
			expect(safe).toHaveTextContent("Not set");
			await userEvent.click(safe);
			await userEvent.click(
				await screen.findByRole("option", { name: "false" }),
			);
			await waitFor(() => expect(safe).toHaveTextContent("false"));
			expect(patch()).toEqual({
				ok: true,
				patch: { tools: { web_fetch: { maxChars: 500, safe: false } } },
			});

			const mode = group.getByRole("combobox", { name: "mode" });
			await userEvent.click(mode);
			await userEvent.click(
				await screen.findByRole("option", { name: "slow" }),
			);
			await waitFor(() =>
				expect(patch()).toEqual({
					ok: true,
					patch: {
						tools: { web_fetch: { maxChars: 500, safe: false, mode: "slow" } },
					},
				}),
			);
		});

		it("shows the defaults of the configuration as placeholders", async () => {
			routes({ maxChars: 5000, mode: "slow" });
			renderEditor({ provider: "p", model: "m", tools: { web_fetch: {} } });
			const group = within(
				await screen.findByRole("group", { name: "web_fetch options" }),
			);
			expect(group.getByLabelText("maxChars")).toHaveAttribute(
				"placeholder",
				"5000",
			);
			expect(group.getByRole("combobox", { name: "mode" })).toHaveTextContent(
				"Default (slow)",
			);
			// Options the configuration does not set show the schema's default.
			expect(group.getByRole("combobox", { name: "safe" })).toHaveTextContent(
				"Not set",
			);
			expect(
				screen.getByRole("link", { name: "Tools settings page" }),
			).toHaveAttribute("href", "/settings/tools");
		});

		it("removes an option whose field is emptied", async () => {
			routes();
			const original: GenerationSettings = {
				provider: "p",
				model: "m",
				tools: { web_fetch: { maxChars: 500, safe: true } },
			};
			const latest = renderEditor(original);
			const patch = patchOf(original, latest);
			await screen.findByRole("switch", { name: "search" });
			const group = within(optionsGroup("web_fetch"));
			const maxChars = group.getByLabelText("maxChars");
			expect(maxChars).toHaveValue("500");
			expect(patch()).toEqual({ ok: true, patch: {} });

			await userEvent.clear(maxChars);
			await waitFor(() =>
				expect(patch()).toEqual({
					ok: true,
					patch: { tools: { web_fetch: { maxChars: null } } },
				}),
			);

			const safe = group.getByRole("combobox", { name: "safe" });
			expect(safe).toHaveTextContent("true");
			await userEvent.click(safe);
			await userEvent.click(
				await screen.findByRole("option", { name: "Not set" }),
			);
			await waitFor(() =>
				expect(patch()).toEqual({
					ok: true,
					patch: { tools: { web_fetch: { maxChars: null, safe: null } } },
				}),
			);
		});

		it("edits options with keys outside the schema as JSON", async () => {
			routes();
			const original: GenerationSettings = {
				provider: "p",
				model: "m",
				tools: { web_fetch: { maxChars: 5, legacy: true } },
			};
			const latest = renderEditor(original);
			const patch = patchOf(original, latest);
			await screen.findByRole("switch", { name: "search" });
			const options = screen.getByLabelText("web_fetch options");
			expect(options).toHaveValue('{\n  "maxChars": 5,\n  "legacy": true\n}');

			await userEvent.clear(options);
			await userEvent.type(options, '{{"maxChars": 5}');
			await waitFor(() =>
				expect(patch()).toEqual({
					ok: true,
					patch: { tools: { web_fetch: { legacy: null } } },
				}),
			);
		});

		it("warns while the chosen provider does not have a tool that is on", async () => {
			mockApi([
				[
					"GET",
					/^\/api\/providers$/,
					() => [
						{ id: "claude", name: "Claude", type: "anthropic" },
						{ id: "plan", name: "Plan", type: "chatgpt" },
					],
				],
				["GET", /^\/api\/providers\/[^/]+\/models$/, () => ({ models: [] })],
				[
					"GET",
					/^\/api\/tools$/,
					() => [
						{
							name: "web_fetch",
							description: "Fetch a web page",
							optionsSchema: webFetchSchema,
							defaults: {},
						},
						{
							name: "web_search",
							description: "Search the web",
							optionsSchema: { type: "object", properties: {} },
							defaults: {},
							providerTypes: ["openai", "chatgpt"],
						},
					],
				],
			]);
			const original: GenerationSettings = { provider: "claude", model: "m" };
			const latest = renderEditor(original);
			const choose = async (name: string) => {
				await userEvent.click(
					screen.getByRole("combobox", { name: "Provider" }),
				);
				await userEvent.click(screen.getByRole("option", { name }));
			};
			const types =
				"Available only with providers of these types: OpenAI, ChatGPT (plan usage).";
			const warning = `The chosen provider does not have this tool, so generations will fail while it is on. ${types}`;

			// Off: only told, and it can be turned on.
			expect(await screen.findByText(types)).toBeInTheDocument();
			const webSearch = screen.getByRole("switch", { name: "web_search" });
			await userEvent.click(webSearch);
			expect(screen.getByText(warning)).toBeInTheDocument();
			expect(screen.queryByText(types)).toBeNull();
			// The settings can still be applied.
			expect(latest()).toMatchObject({
				ok: true,
				settings: { tools: { web_search: {} } },
			});

			await choose("Plan");
			expect(screen.queryByText(/Available only/)).toBeNull();
			await userEvent.click(webSearch);
			expect(screen.queryByText(/Available only/)).toBeNull();
			await userEvent.click(webSearch);

			await choose("Claude");
			expect(screen.getByText(warning)).toBeInTheDocument();
			expect(webSearch).toBeChecked();
		});

		it("marks only the provider's tools and the compaction as provider-specific", async () => {
			mockApi([
				[
					"GET",
					/^\/api\/providers$/,
					() => [
						{
							id: "p",
							name: "Named",
							type: "openai",
							supportsCompaction: true,
							options: {
								key: "openai",
								fields: { type: "object", properties: {} },
							},
						},
					],
				],
				["GET", /^\/api\/providers\/p\/models$/, () => ({ models: [] })],
				[
					"GET",
					/^\/api\/tools$/,
					() => [
						{
							name: "web_fetch",
							description: "Fetch a web page",
							optionsSchema: webFetchSchema,
							defaults: {},
						},
						{
							name: "web_search",
							description: "Search the web",
							optionsSchema: { type: "object", properties: {} },
							defaults: {},
							providerTypes: ["openai", "chatgpt"],
						},
					],
				],
			]);
			renderEditor({ provider: "p", model: "m" });
			await screen.findByRole("switch", { name: "web_search" });
			const marked = screen
				.getAllByText("Provider-specific")
				.map((badge) => badge.parentElement?.querySelector("label"));
			expect(marked.map((label) => label?.textContent)).toEqual([
				"web_search",
				"Compact history above (tokens)",
			]);
			expect(
				screen.getByRole("textbox", { name: "Compact history above (tokens)" }),
			).toBeInTheDocument();
		});

		it("does not warn about a provider it does not know", async () => {
			mockApi([
				["GET", /^\/api\/providers$/, () => []],
				["GET", /^\/api\/providers\/gone\/models$/, () => ({ models: [] })],
				[
					"GET",
					/^\/api\/tools$/,
					() => [
						{
							name: "web_search",
							description: "Search the web",
							optionsSchema: { type: "object", properties: {} },
							defaults: {},
							providerTypes: ["openai"],
						},
					],
				],
			]);
			renderEditor({ provider: "gone", model: "m", tools: { web_search: {} } });
			expect(await screen.findByText("Search the web")).toBeInTheDocument();
			expect(
				await screen.findByText("This provider is not configured"),
			).toBeInTheDocument();
			expect(screen.queryByText(/Available only/)).toBeNull();
		});

		it("shows a tool that is no longer available so that it can be turned off", async () => {
			routes();
			const original: GenerationSettings = {
				provider: "p",
				model: "m",
				tools: { removed: { a: 1 }, web_fetch: {} },
			};
			const latest = renderEditor(original);
			expect(
				await screen.findByText(/This tool is no longer available/),
			).toBeInTheDocument();
			const removed = screen.getByRole("switch", { name: "removed" });
			expect(screen.getByLabelText("removed options")).toHaveValue(
				'{\n  "a": 1\n}',
			);

			await userEvent.click(removed);
			expect(screen.queryByRole("switch", { name: "removed" })).toBeNull();
			const result = latest();
			if (result?.ok !== true) throw new Error("invalid");
			expect(settingsPatch(original, result.settings)).toEqual({
				ok: true,
				patch: { tools: { removed: null } },
			});
		});

		it("locks web_fetch while the URL prefetch is on", async () => {
			routes();
			const original: GenerationSettings = { provider: "p", model: "m" };
			const latest = renderEditor(original);
			const patch = patchOf(original, latest);
			const webFetch = await screen.findByRole("switch", { name: "web_fetch" });
			expect(webFetch).toBeEnabled();

			const mode = screen.getByRole("combobox", { name: "Prefetch" });
			await userEvent.click(mode);
			await userEvent.click(
				await screen.findByRole("option", { name: /stop if a fetch fails/ }),
			);
			await waitFor(() =>
				expect(webFetch).toHaveAttribute("aria-checked", "true"),
			);
			expect(webFetch).toBeDisabled();
			expect(
				screen.getByText("In use by the URL prefetch"),
			).toBeInTheDocument();
			expect(patch()).toEqual({
				ok: true,
				patch: { prefetchUrls: { onError: "fail" }, tools: { web_fetch: {} } },
			});

			const maxChars = within(optionsGroup("web_fetch")).getByLabelText(
				"maxChars",
			);
			await userEvent.type(maxChars, "500");
			await userEvent.type(screen.getByLabelText("Max URLs"), "0");
			expect(screen.getByLabelText("Max URLs")).toHaveAttribute(
				"aria-invalid",
				"true",
			);
			await userEvent.clear(screen.getByLabelText("Max URLs"));
			await userEvent.type(screen.getByLabelText("Max URLs"), "2");
			await waitFor(() =>
				expect(patch()).toEqual({
					ok: true,
					patch: {
						prefetchUrls: { onError: "fail", maxUrls: 2 },
						tools: { web_fetch: { maxChars: 500 } },
					},
				}),
			);

			await userEvent.click(mode);
			await userEvent.click(await screen.findByRole("option", { name: "Off" }));
			await waitFor(() => expect(webFetch).toBeEnabled());
			expect(webFetch).toHaveAttribute("aria-checked", "true");
			expect(patch()).toEqual({
				ok: true,
				patch: { tools: { web_fetch: { maxChars: 500 } } },
			});
		});

		it("shows web_fetch as enabled for settings with the prefetch only", async () => {
			routes();
			renderEditor({
				provider: "p",
				model: "m",
				prefetchUrls: { onError: "continue" },
			});
			const webFetch = await screen.findByRole("switch", { name: "web_fetch" });
			expect(webFetch).toHaveAttribute("aria-checked", "true");
			expect(webFetch).toBeDisabled();
		});

		it("edits the step limit", async () => {
			routes();
			const latest = renderEditor({ provider: "p", model: "m" });
			const maxSteps = screen.getByLabelText("Max steps");
			expect(maxSteps).toHaveAttribute("placeholder", "8");

			await userEvent.type(maxSteps, "0");
			expect(maxSteps).toHaveAttribute("aria-invalid", "true");
			expect(latest()?.ok).toBe(false);

			await userEvent.clear(maxSteps);
			await userEvent.type(maxSteps, "3");
			await waitFor(() =>
				expect(latest()).toEqual({
					ok: true,
					settings: { provider: "p", model: "m", maxSteps: 3 },
				}),
			);
		});
	});
});
