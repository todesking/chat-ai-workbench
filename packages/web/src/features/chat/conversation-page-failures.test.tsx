import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { conversation, generation, message } from "../../test-fixtures.ts";
import {
	deferred,
	mockApi,
	Reply,
	renderApp,
	shownToasts,
} from "../../test-utils.tsx";

vi.mock("../../api/generation-stream.ts", () => ({
	subscribeGeneration: () => () => {},
}));

// Every operation on the conversation fails once `held` resolves.
async function openPage({
	running = false,
	held,
}: {
	running?: boolean;
	held?: Promise<void>;
} = {}) {
	const refuse = async () => {
		await held;
		return new Reply(500, {
			error: { code: "internal", message: "Disk full" },
		});
	};
	mockApi([
		[
			"GET",
			/^\/api\/conversations\/c1$/,
			() =>
				conversation.detail("c1", {
					activeLeafId: "a1b",
					messages: [
						message.user("u1", { text: "Question" }),
						message.reply("a1", { parentId: "u1", text: "Reply a1" }),
						message.reply("a1b", {
							parentId: "u1",
							text: "Reply a1b",
							generation: { status: running ? "running" : "complete" },
						}),
					],
				}),
		],
		[
			"GET",
			/^\/api\/generations\/g-a1b$/,
			() =>
				generation.snapshot("g-a1b", {
					settings: { provider: "p", model: "model-x" },
				}),
		],
		["POST", /^\/api\/conversations\/c1\/messages$/, refuse],
		["PATCH", /^\/api\/conversations\/c1$/, refuse],
		["POST", /^\/api\/generations\/g-a1b\/abort$/, refuse],
	]);
	return renderApp("/c/c1");
}

async function clickActionOf(text: string, name: string) {
	const article = (await screen.findByText(text)).closest("article");
	if (article === null) throw new Error("no article");
	await userEvent.click(within(article).getByRole("button", { name }));
}

async function openRegenerateDialog() {
	await clickActionOf("Reply a1b", "Regenerate");
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Regenerate with changes…" }),
	);
	const dialog = within(await screen.findByRole("dialog"));
	const systemPrompt = await dialog.findByLabelText("System prompt");
	await userEvent.type(systemPrompt, "Be brief");
	return { dialog, systemPrompt };
}

async function send() {
	await userEvent.type(
		await screen.findByRole("textbox", { name: "Message" }),
		"Hi{Control>}{Enter}{/Control}",
	);
}

describe("a failure on the conversation page", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		// Else the next test's page shows them.
		toast.dismiss();
	});

	it.each([
		{
			operation: "sending",
			running: false,
			operate: send,
			told: "Could not send the message",
		},
		{
			operation: "editing",
			running: false,
			operate: async () => {
				await clickActionOf("Question", "Edit");
				await userEvent.type(
					await screen.findByRole("textbox", { name: "Edit message" }),
					"!{Control>}{Enter}{/Control}",
				);
			},
			told: "Could not send the edited message",
		},
		{
			operation: "regenerating",
			running: false,
			operate: async () => {
				await clickActionOf("Reply a1b", "Regenerate");
				await userEvent.click(
					await screen.findByRole("menuitem", { name: "Regenerate" }),
				);
			},
			told: "Could not regenerate the reply",
		},
		{
			operation: "stopping",
			running: true,
			operate: async () => {
				await userEvent.click(
					await screen.findByRole("button", { name: "Stop" }),
				);
			},
			told: "Could not stop the generation",
		},
		{
			operation: "switching the version",
			running: false,
			operate: async () => {
				await userEvent.click(
					await screen.findByRole("button", { name: "Previous version" }),
				);
			},
			told: "Could not switch to the other version",
		},
	])("is told of $operation", async ({ running, operate, told }) => {
		await openPage({ running });
		await operate();
		await waitFor(() => expect(shownToasts()).toEqual([[told, "Disk full"]]));
	});

	it("is told of regenerating with changes in the open dialog only", async () => {
		await openPage();
		const { dialog, systemPrompt } = await openRegenerateDialog();
		await userEvent.click(dialog.getByRole("button", { name: "Regenerate" }));
		expect(await dialog.findByRole("alert")).toHaveTextContent("Disk full");
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(shownToasts()).toEqual([]);
		expect(systemPrompt).toHaveValue("Be brief");
		expect(dialog.getByRole("button", { name: "Regenerate" })).toBeEnabled();
	});

	it("is told of regenerating with changes after closing the dialog", async () => {
		const held = deferred();
		await openPage({ held: held.promise });
		const { dialog } = await openRegenerateDialog();
		await userEvent.click(dialog.getByRole("button", { name: "Regenerate" }));
		await userEvent.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(shownToasts()).toEqual([]);
		held.resolve();
		await waitFor(() =>
			expect(shownToasts()).toEqual([
				["Could not regenerate the reply", "Disk full"],
			]),
		);
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(shownToasts()).toHaveLength(1);
	});

	it("is told of what was sent, though a message is being edited", async () => {
		await openPage();
		await clickActionOf("Question", "Edit");
		await screen.findByRole("textbox", { name: "Edit message" });
		await send();
		await waitFor(() =>
			expect(shownToasts()).toEqual([
				["Could not send the message", "Disk full"],
			]),
		);
	});

	it("is told after leaving the page", async () => {
		const held = deferred();
		const { router } = await openPage({ held: held.promise });
		await send();
		await router.navigate({ to: "/trash" });
		await screen.findByRole("heading", { name: "Trash" });
		held.resolve();
		await waitFor(() =>
			expect(shownToasts()).toEqual([
				["Could not send the message", "Disk full"],
			]),
		);
	});
});
