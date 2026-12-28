import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	conversation,
	generation,
	message,
	project,
} from "../test-fixtures.ts";
import {
	type ApiRoute,
	answerUnsaved,
	chooseModel,
	mockApi,
	renderApp,
	UNSAVED_QUESTION,
} from "../test-utils.tsx";

vi.mock("../api/generation-stream.ts", () => ({
	subscribeGeneration: () => () => {},
}));

const SETTINGS = { provider: "p", model: "m", system: "Be brief." };
const API_KEY = "sk-very-secret";

const ROUTES: ApiRoute[] = [
	[
		"GET",
		/^\/api\/conversations$/,
		() => ({
			items: [conversation.summary("c1", { title: "Ferries" })],
			nextCursor: null,
		}),
	],
	[
		"GET",
		/^\/api\/conversations\/c1$/,
		() =>
			conversation.detail("c1", {
				activeLeafId: "a1",
				messages: [
					message.user("u1", { text: "Question" }),
					message.reply("a1", { parentId: "u1", text: "Answer" }),
				],
			}),
	],
	[
		"GET",
		/^\/api\/conversations\/c1\/effective-settings$/,
		() => ({ settings: SETTINGS, source: { type: "default" } }),
	],
	[
		"GET",
		/^\/api\/generations\/g-a1$/,
		() => generation.snapshot("g-a1", { settings: SETTINGS }),
	],
	[
		"GET",
		/^\/api\/projects$/,
		() => ({ items: [project("pr1", { name: "Alpha" })] }),
	],
	[
		"GET",
		/^\/api\/projects\/pr1$/,
		() => project("pr1", { name: "Alpha", presetId: "p1" }),
	],
	["GET", /^\/api\/projects\/pr1\/documents$/, () => ({ items: [] })],
	[
		"GET",
		/^\/api\/presets$/,
		() => [
			{ id: "p1", name: "Default", settings: SETTINGS },
			{ id: "p2", name: "Other", settings: SETTINGS },
		],
	],
	[
		"GET",
		/^\/api\/providers$/,
		() => [
			{
				id: "p",
				name: null,
				type: "openai",
				apiKey: { secret: "p", hasSecret: true },
			},
		],
	],
	[
		"GET",
		/^\/api\/providers\/p\/models$/,
		() => ({ models: [{ id: "m" }, { id: "n" }] }),
	],
];

const click = async (name: string) =>
	userEvent.click(await screen.findByRole("button", { name }));

const menu = (button: string, item: string) => async () => {
	await click(button);
	await userEvent.click(await screen.findByRole("menuitem", { name: item }));
};

const type = (label: string, text: string) => async (dialog: HTMLElement) =>
	userEvent.type(await within(dialog).findByLabelText(label), text);

const choose =
	(label: string, option: string) => async (dialog: HTMLElement) => {
		await userEvent.click(
			await within(dialog).findByRole("combobox", { name: label }),
		);
		await userEvent.click(await screen.findByRole("option", { name: option }));
	};

const chooseOtherModel = async (dialog: HTMLElement) =>
	chooseModel(await within(dialog).findByLabelText("Model"), "n");

const inProvider = (button: string) => async () => {
	const item = await screen.findByRole("listitem", { name: "p" });
	await userEvent.click(
		await within(item).findByRole("button", { name: button }),
	);
};

const inPreset = (button: string) => async () => {
	const item = await screen.findByRole("listitem", { name: "Default" });
	await userEvent.click(
		await within(item).findByRole("button", { name: button }),
	);
};

type Case = {
	dialog: string;
	path: string;
	open: () => Promise<void>;
	// Ways to change something, by name.
	changes: Record<string, (dialog: HTMLElement) => Promise<void>>;
	target: string;
};

const CASES: Case[] = [
	{
		dialog: "Rename conversation",
		path: "/settings/general",
		open: menu("Actions for Ferries", "Rename…"),
		changes: { title: type("Title", "!") },
		target: "the conversation title",
	},
	{
		dialog: "Rename project",
		path: "/settings/general",
		open: menu("Actions for Alpha", "Rename…"),
		changes: { name: type("Name", "!") },
		target: "the project name",
	},
	{
		dialog: "New project",
		path: "/settings/general",
		open: () => click("New project"),
		changes: { name: type("Name", "Beta") },
		target: "the new project",
	},
	{
		dialog: "New text document",
		path: "/p/pr1?tab=documents",
		open: () => click("New text document"),
		changes: { name: type("Name", "Memo") },
		target: "the new document",
	},
	{
		dialog: "Project settings",
		path: "/p/pr1",
		open: () => click("Settings"),
		changes: { name: type("Name", "!"), preset: choose("Preset", "Other") },
		target: "the project settings",
	},
	{
		dialog: "Add provider",
		path: "/settings/providers",
		open: () => click("Add provider"),
		changes: { name: type("Name", "Work"), key: type("API key", API_KEY) },
		target: "the new provider",
	},
	{
		dialog: "Edit p",
		path: "/settings/providers",
		open: inProvider("Edit"),
		changes: {
			models: type("Models", "m2"),
			key: type("API key", API_KEY),
		},
		target: "this provider",
	},
	{
		dialog: "Add preset",
		path: "/settings/presets",
		open: () => click("Add preset"),
		changes: { name: type("Name", "Fast"), prompt: type("System prompt", "x") },
		target: "the new preset",
	},
	{
		dialog: "Edit Default",
		path: "/settings/presets",
		open: inPreset("Edit"),
		changes: { name: type("Name", "!"), model: chooseOtherModel },
		target: "this preset",
	},
	{
		dialog: "Generation settings",
		path: "/c/c1",
		open: () => click("Generation settings"),
		changes: { temperature: type("Temperature", "1"), model: chooseOtherModel },
		target: "the generation settings",
	},
	{
		dialog: "Regenerate with changes",
		path: "/c/c1",
		open: menu("Regenerate", "Regenerate with changes…"),
		changes: { prompt: type("System prompt", "x") },
		target: "the generation settings",
	},
];

const cancel = (dialog: HTMLElement) =>
	userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

describe("a dialog with input", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	describe.each(CASES)("$dialog", ({ dialog: name, path, ...dialogCase }) => {
		const openDialog = async () => {
			mockApi(ROUTES);
			await renderApp(path);
			await dialogCase.open();
			const dialog = await screen.findByRole("dialog", { name });
			await within(dialog).findByRole("button", { name: "Cancel" });
			return dialog;
		};

		it("is canceled without a question when nothing was changed", async () => {
			await cancel(await openDialog());
			expect(screen.queryByRole("dialog")).toBeNull();
		});

		it.each(Object.entries(dialogCase.changes))(
			"asks before a change of the %s is lost",
			async (_change, change) => {
				const dialog = await openDialog();
				await change(dialog);
				await cancel(dialog);
				const question = screen.getByRole("dialog", { name: UNSAVED_QUESTION });
				expect(question).toHaveTextContent(
					`Your changes to ${dialogCase.target} have not been saved.`,
				);
				expect(document.body).not.toHaveTextContent(API_KEY);
				await answerUnsaved("Keep editing");
				expect(dialog).toBeInTheDocument();

				await cancel(dialog);
				await answerUnsaved("Discard changes");
				await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
			},
		);
	});
});
