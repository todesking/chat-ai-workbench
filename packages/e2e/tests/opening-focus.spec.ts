import type { Page } from "@playwright/test";
import {
	type ApiClient,
	createConversation,
	createProject,
	sendMessage,
	waitForConversation,
} from "../src/api.ts";
import type { FakeLlm } from "../src/fake-llm.ts";
import { expect, test } from "../src/fixtures.ts";
import { nextFrames } from "../src/selection.ts";
import {
	animationsFinished,
	asideAssistantMessages,
	askButton,
	askDialog,
	askMessageBox,
	assistantMessages,
	expectFocusedAtEnd,
	messageBox,
	projectsSection,
	sidebar,
} from "../src/ui.ts";

type Name = "home" | "project" | "conversation";

const HEADINGS = {
	home: "New chat",
	project: "Garden",
	conversation: "Alpha",
};

async function createPages(api: ApiClient, llm: FakeLlm) {
	const project = await createProject(api, HEADINGS.project);
	const conversation = await createConversation(api, {
		title: HEADINGS.conversation,
	});
	llm.reply("An answer with several words.");
	await sendMessage(api, conversation.id, null, "Question");
	await waitForConversation(api, conversation.id);
	return {
		home: "/",
		project: `/p/${project.id}`,
		conversation: `/c/${conversation.id}`,
	};
}

async function expectOpen(page: Page, name: Name): Promise<void> {
	await expect(
		page.locator("main").getByRole("heading", { name: HEADINGS[name] }),
	).toBeVisible();
	await expect(messageBox(page)).toBeVisible();
	if (name === "conversation") {
		await expect(assistantMessages(page)).toHaveAttribute("aria-busy", "false");
	}
}

function sidebarLink(page: Page, name: Name) {
	if (name === "home") return page.getByRole("link", { name: HEADINGS.home });
	const list = name === "project" ? projectsSection(page) : sidebar(page);
	return list.getByRole("link", { name: HEADINGS[name] });
}

const searchBox = (page: Page) =>
	page.getByRole("searchbox", { name: "Search conversations" });

for (const { where, viewport } of [
	{ where: "wide", viewport: { width: 1280, height: 900 } },
	{ where: "narrow", viewport: { width: 600, height: 900 } },
]) {
	test(`focuses the composer of every page opened with a mouse on a ${where} screen`, async ({
		page,
		api,
		llm,
	}) => {
		await page.setViewportSize(viewport);
		const paths = await createPages(api, llm);
		const expectFocused = async (name: Name) => {
			await expectOpen(page, name);
			await expectFocusedAtEnd(messageBox(page));
		};
		const follow = async (name: Name) => {
			if (where === "narrow") {
				await page.getByRole("button", { name: "Open sidebar" }).click();
				await animationsFinished(page.getByRole("dialog", { name: "Sidebar" }));
			}
			await sidebarLink(page, name).click();
			await expect(page.getByRole("dialog")).toHaveCount(0);
			await expectFocused(name);
		};

		for (const name of ["home", "project", "conversation"] as const) {
			await test.step(`${name}, by its address and reloaded`, async () => {
				await page.goto(paths[name]);
				await expectFocused(name);
				// Kept as the draft, for the caret to have an end to go to.
				await page.keyboard.type(`For ${name}`);
				await page.reload();
				await expectFocused(name);
				await expect(messageBox(page)).toHaveValue(`For ${name}`);
			});
		}

		await page.goto("/");
		await expectFocused("home");
		for (const time of ["first", "second"]) {
			await test.step(`by the sidebar's links, the ${time} time`, async () => {
				for (const name of ["conversation", "project", "home"] as const) {
					await follow(name);
				}
			});
		}
		await test.step("back and forward", async () => {
			for (const name of ["project", "conversation", "home"] as const) {
				await page.goBack();
				await expectFocused(name);
			}
			for (const name of ["conversation", "project"] as const) {
				await page.goForward();
				await expectFocused(name);
			}
		});
		await test.step("back to pages to load again", async () => {
			await page.reload();
			await expectFocused("project");
			for (const name of ["conversation", "home"] as const) {
				await page.goBack();
				await expectFocused(name);
			}
		});
	});
}

test("focuses the composer though a field outside the page had the focus before", async ({
	page,
}) => {
	await page.goto("/");
	await expect(messageBox(page)).toBeFocused();
	await searchBox(page).fill("ferry");
	await page.keyboard.press("Enter");
	await expect(page).toHaveURL(/\/search/);
	await searchBox(page).click();
	await page.goBack();
	await expect(messageBox(page)).toBeFocused();
});

for (const name of ["project", "conversation"] as const) {
	test(`leaves the focus where the user has put it while the ${name} loads`, async ({
		page,
		api,
		llm,
	}) => {
		const paths = await createPages(api, llm);
		let release = () => {};
		await page.route(
			(url) => /^\/api\/(projects|conversations)\/[^/]+$/.test(url.pathname),
			async (route) => {
				await new Promise<void>((resolve) => {
					release = resolve;
				});
				await route.continue();
			},
		);
		const open = async () => {
			await page.goto(paths[name]);
			await expect(
				page.getByRole("heading", { name: "Loading…" }),
			).toBeVisible();
		};

		await test.step("in the sidebar's search", async () => {
			await open();
			await searchBox(page).click();
			await page.keyboard.type("fer");
			release();
			await expectOpen(page, name);
			await nextFrames(page);
			await page.keyboard.type("ry");
			await expect(searchBox(page)).toHaveValue("ferry");
			await expect(messageBox(page)).toHaveValue("");
		});

		await test.step("in a dialog", async () => {
			await open();
			await projectsSection(page)
				.getByRole("button", { name: "New project" })
				.click();
			const field = page.getByRole("dialog").getByLabel("Name");
			await expect(field).toBeFocused();
			await page.keyboard.type("Orch");
			release();
			await expect(page.locator("main textarea")).toBeVisible();
			await nextFrames(page);
			await page.keyboard.type("ard");
			await expect(field).toHaveValue("Orchard");
		});
	});
}

test.describe("on a touch screen", () => {
	test.use({
		viewport: { width: 1180, height: 746 },
		hasTouch: true,
		isMobile: true,
	});

	test("focuses the composer of no page opened, but that of a new aside's dialog", async ({
		page,
		api,
		llm,
	}) => {
		const paths = await createPages(api, llm);
		const expectNotFocused = async (name: Name) => {
			await expectOpen(page, name);
			await nextFrames(page);
			await expect(page.locator("textarea:focus, input:focus")).toHaveCount(0);
		};

		for (const name of ["home", "project", "conversation"] as const) {
			await page.goto(paths[name]);
			await expectNotFocused(name);
		}
		expect(await page.evaluate(() => matchMedia("(hover: none)").matches)).toBe(
			true,
		);

		await page.goto("/");
		for (let time = 0; time < 2; time++) {
			for (const name of ["conversation", "project", "home"] as const) {
				await sidebarLink(page, name).tap();
				await expectNotFocused(name);
			}
		}
		for (const name of ["project", "conversation"] as const) {
			await page.goBack();
			await expectNotFocused(name);
		}

		await test.step("a new aside", async () => {
			await assistantMessages(page)
				.getByText("several words")
				.evaluate((element) =>
					document.getSelection()?.selectAllChildren(element),
				);
			await expect(askButton(page)).toBeVisible();
			await askButton(page).tap();
			await expectFocusedAtEnd(askMessageBox(page));

			// Sent, it leaves the reply in view without the soft keyboard.
			llm.reply("Aside answer");
			await askDialog(page).getByRole("button", { name: "Send" }).tap();
			await expect(asideAssistantMessages(page)).toContainText("Aside answer");
			await nextFrames(page);
			await expect(page.locator("textarea:focus, input:focus")).toHaveCount(0);
		});
	});
});
