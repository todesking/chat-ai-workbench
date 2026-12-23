import type { Page } from "@playwright/test";
import {
	createConversation,
	getConversation,
	sendMessage,
	waitForConversation,
} from "../src/api.ts";
import { expect, restartTest as test } from "../src/fixtures.ts";
import {
	assistantMessages,
	chooseConversationAction,
	sidebar,
} from "../src/ui.ts";

// Chromium's EventSource reconnects 3 s after a dropped connection, and the
// page subscribes again 1 s after a failed subscription at first, so no
// request in this window means that neither is pending.
const QUIET_WINDOW_MS = 4000;

// Counts the page's requests to a generation's event stream.
function eventRequests(page: Page, generationId: string) {
	const path = `/api/generations/${generationId}/events`;
	const requests: string[] = [];
	page.on("request", (request) => {
		if (new URL(request.url()).pathname === path) requests.push(request.url());
	});
	return requests;
}

async function expectNoMoreRequests(page: Page, requests: unknown[]) {
	const count = requests.length;
	// A fixed wait: the test needs a period without requests.
	await page.waitForTimeout(QUIET_WINDOW_MS);
	expect(requests.length).toBe(count);
}

// A conversation whose reply is being generated with "Partial answer" saved,
// open on the page.
async function openPartialReply(
	page: Page,
	api: Parameters<typeof createConversation>[0],
	llm: { replyStream(): { send(text: string): Promise<void> } },
) {
	const conversation = await createConversation(api, { title: "Restart" });
	const stream = llm.replyStream();
	const posted = await sendMessage(api, conversation.id, null, "Question");
	const generationId = posted.generation?.id;
	if (generationId === undefined) throw new Error("No generation");
	const requests = eventRequests(page, generationId);
	await page.goto(`/c/${conversation.id}`);
	const reply = assistantMessages(page).first();
	await stream.send("Partial answer");
	await expect(reply.getByText("Partial answer")).toBeVisible();
	// Saved by the periodic flush, so that it survives a crash.
	await expect
		.poll(async () =>
			JSON.stringify((await getConversation(api, conversation.id)).messages),
		)
		.toContain("Partial answer");
	return { conversation, reply, requests };
}

test("shows a reply interrupted by a server crash as failed once the server is back", async ({
	page,
	api,
	llm,
	childServer,
}) => {
	const { reply, requests } = await openPartialReply(page, api, llm);

	await childServer.stop("SIGKILL");
	await childServer.start();
	await expect(
		reply.getByText("The generation was interrupted by a server shutdown"),
	).toBeVisible({ timeout: 15_000 });
	await expect(reply.getByText("Partial answer")).toBeVisible();
	await expect(reply).toHaveAttribute("aria-busy", "false");
	// Subscribed again after the crash.
	expect(requests.length).toBeGreaterThan(1);

	await expectNoMoreRequests(page, requests);
});

test("shows a reply aborted by a server shutdown once the server is back", async ({
	page,
	api,
	llm,
	childServer,
}) => {
	const { reply, requests } = await openPartialReply(page, api, llm);

	// The page may miss the aborted event, as the shutdown closes the
	// connections right after the generation is aborted.
	await childServer.stop("SIGTERM");
	await childServer.start();
	await expect(reply.getByText("Aborted", { exact: true })).toBeVisible({
		timeout: 15_000,
	});
	await expect(reply.getByText("Partial answer")).toBeVisible();
	await expect(reply).toHaveAttribute("aria-busy", "false");
	await expectNoMoreRequests(page, requests);

	await page.reload();
	await expect(reply.getByText("Aborted", { exact: true })).toBeVisible();
	await expect(reply.getByText("Partial answer")).toBeVisible();
});

for (const [name, signal] of [
	["crash", "SIGKILL"],
	["shutdown", "SIGTERM"],
] as const) {
	test(`lets a title be regenerated again after a server ${name} stopped it`, async ({
		page,
		api,
		llm,
		childServer,
	}) => {
		const conversation = await createConversation(api, { title: "Old title" });
		await sendMessage(api, conversation.id, null, "Question");
		await waitForConversation(api, conversation.id);
		await page.goto(`/c/${conversation.id}`);
		await expect(assistantMessages(page)).toBeVisible();
		const title = llm.titleStream();
		await chooseConversationAction(page, "Old title", "Regenerate title");
		await title.request;
		const menuButton = sidebar(page).getByRole("button", {
			name: "Actions for Old title",
		});
		const item = page.getByRole("menuitem", { name: "Regenerate title" });
		await menuButton.click();
		await expect(item).toHaveAttribute("aria-disabled", "true");

		await childServer.stop(signal);
		await childServer.start();
		// The open menu follows.
		await expect(item).not.toHaveAttribute("aria-disabled", {
			timeout: 15_000,
		});
		llm.title("New title");
		await item.click();
		await expect(
			page.getByRole("heading", { level: 1, name: "New title" }),
		).toBeVisible();
	});
}

test("shows in the sidebar whether the server is running", async ({
	page,
	childServer,
}) => {
	await page.goto("/");
	const connected = page.getByText("Server connected");
	const unavailable = page.getByText("Server unavailable");
	await expect(connected).toBeVisible();

	await childServer.stop("SIGTERM");
	await expect(unavailable).toBeVisible({ timeout: 15_000 });

	await childServer.start();
	await expect(connected).toBeVisible({ timeout: 15_000 });
});

test("catches up on changes made before it has reconnected to the server", async ({
	page,
	api,
	childServer,
}) => {
	const conversation = await createConversation(api, { title: "Before" });
	const heading = (name: string) =>
		page.getByRole("heading", { level: 1, name, exact: true });
	const connections: string[] = [];
	page.on("response", (response) => {
		if (new URL(response.url()).pathname === "/api/events") {
			connections.push(response.url());
		}
	});
	await page.goto(`/c/${conversation.id}`);
	await expect(heading("Before")).toBeVisible();
	await expect.poll(() => connections.length).toBe(1);

	await childServer.stop("SIGTERM");
	await childServer.start();
	await api.api.conversations[":id"].$patch({
		param: { id: conversation.id },
		json: { title: "After" },
	});
	await expect(heading("After")).toBeVisible({ timeout: 15_000 });
	await expect(
		sidebar(page).getByRole("link", { name: "After" }),
	).toBeVisible();
	expect(connections).toHaveLength(2);
});
