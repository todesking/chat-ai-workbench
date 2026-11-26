import type { GenerationSettings } from "@caw/core/settings";
import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createQueryClient } from "../../lib/query.ts";
import { type SettingsResult, settingsPatch } from "../../lib/settings-form.ts";
import { mockApi, Reply } from "../../test-utils.tsx";
import {
	GenerationSettingsEditor,
	useSettingsDraft,
} from "./generation-settings-editor.tsx";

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

describe("GenerationSettingsEditor", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("offers the manual models when the provider's model list fails", async () => {
		mockApi([
			["GET", /^\/api\/providers$/, () => [{ name: "p", type: "openai" }]],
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
		const model = screen.getByLabelText("Model");
		const list = document.getElementById(model.getAttribute("list") ?? "");
		expect(list?.querySelector("option")).toHaveValue("manual-1");
		// Without presets there is no preset field (as in the preset editor).
		expect(screen.queryByLabelText("Preset")).toBeNull();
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
		const routes = () =>
			mockApi([
				["GET", /^\/api\/providers$/, () => []],
				["GET", /^\/api\/providers\/p\/models$/, () => ({ models: [] })],
				[
					"GET",
					/^\/api\/tools$/,
					() => [
						{ name: "web_fetch", description: "Fetch a web page" },
						{ name: "search", description: "Search the web" },
					],
				],
			]);

		it("turns tools on and off and edits their options", async () => {
			routes();
			const original: GenerationSettings = {
				provider: "p",
				model: "m",
				tools: { search: {} },
			};
			const latest = renderEditor(original);
			const patch = () => {
				const result = latest();
				if (result?.ok !== true) throw new Error("invalid");
				return settingsPatch(original, result.settings);
			};
			const webFetch = await screen.findByRole("switch", { name: "web_fetch" });
			expect(screen.getByText("Fetch a web page")).toBeInTheDocument();
			expect(webFetch).toHaveAttribute("aria-checked", "false");
			expect(screen.getByRole("switch", { name: "search" })).toHaveAttribute(
				"aria-checked",
				"true",
			);
			expect(screen.queryByLabelText("web_fetch options")).toBeNull();

			await userEvent.click(webFetch);
			const options = screen.getByLabelText("web_fetch options");
			expect(options).toHaveValue("");
			expect(patch()).toEqual({
				ok: true,
				patch: { tools: { web_fetch: {} } },
			});

			await userEvent.type(options, "{{");
			expect(options).toHaveAttribute("aria-invalid", "true");
			expect(screen.getByText(/^Invalid JSON/)).toBeInTheDocument();
			expect(latest()?.ok).toBe(false);

			await userEvent.clear(options);
			await userEvent.type(options, '{{"maxChars": 500}');
			await waitFor(() =>
				expect(patch()).toEqual({
					ok: true,
					patch: { tools: { web_fetch: { maxChars: 500 } } },
				}),
			);

			await userEvent.click(screen.getByRole("switch", { name: "search" }));
			expect(screen.queryByLabelText("search options")).toBeNull();
			expect(patch()).toEqual({
				ok: true,
				patch: { tools: { web_fetch: { maxChars: 500 }, search: null } },
			});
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
