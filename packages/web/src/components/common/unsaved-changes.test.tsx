import {
	createBrowserHistory,
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
	type RouterHistory,
	RouterProvider,
} from "@tanstack/react-router";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createContext, StrictMode, useContext, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	UnsavedChangesProvider,
	useConfirmDiscard,
	useUnsavedChanges,
} from "./unsaved-changes.tsx";

type Changes = Parameters<typeof useUnsavedChanges>[0];

const memo: Changes = { unsaved: true, target: "the memo" };
const title: Changes = { unsaved: true, target: "the title" };

// What the test reaches of the components rendered.
class Probe {
	initial: Changes[];
	show = (_: Changes[]) => {};
	confirm: ReturnType<typeof useConfirmDiscard> = async () => false;
	readonly handles = new Map<string, ReturnType<typeof useUnsavedChanges>>();
	constructor(initial: Changes[]) {
		this.initial = initial;
	}
}

const ProbeContext = createContext(new Probe([]));

function Input({ changes }: { changes: Changes }) {
	useContext(ProbeContext).handles.set(
		changes.target,
		useUnsavedChanges(changes),
	);
	return null;
}

function Asking() {
	useContext(ProbeContext).confirm = useConfirmDiscard();
	return null;
}

function Root() {
	const probe = useContext(ProbeContext);
	const [shown, setShown] = useState(probe.initial);
	probe.show = setShown;
	return (
		<UnsavedChangesProvider>
			<Asking />
			{shown.map((changes) => (
				<Input key={changes.target} changes={changes} />
			))}
		</UnsavedChangesProvider>
	);
}

// Renders an `Input` for each item of `initial`, at "/a".
async function renderChanges(
	initial: Changes[],
	history: RouterHistory = createMemoryHistory({ initialEntries: ["/a"] }),
) {
	const probe = new Probe(initial);
	const root = createRootRoute({ component: Root });
	const router = createRouter({
		history,
		routeTree: root.addChildren([
			createRoute({ getParentRoute: () => root, path: "/$page" }),
		]),
	});
	render(
		<StrictMode>
			<ProbeContext value={probe}>
				<RouterProvider router={router} />
			</ProbeContext>
		</StrictMode>,
	);
	await act(() => router.load());

	return {
		router,
		show: (changes: Changes[]) => act(() => probe.show(changes)),
		go: (href: string) =>
			act(async () => {
				router.history.push(href);
			}),
		// Calls the function of `useConfirmDiscard`; `answer` is null until it
		// resolves.
		ask: async (...targets: string[]) => {
			const asked: { answer: boolean | null } = { answer: null };
			await act(async () => {
				const handles = targets.flatMap(
					(target) => probe.handles.get(target) ?? [],
				);
				void probe.confirm(handles).then((discard) => {
					asked.answer = discard;
				});
			});
			return asked;
		},
		expectAt: (href: string) =>
			waitFor(() => expect(router.state.location.href).toBe(href)),
	};
}

// The only question on the page.
const question = () =>
	screen.getByRole("dialog", { name: "Discard unsaved changes?" });

const button = (name: string) =>
	within(question()).getByRole("button", { name });

const answer = (name: string) => userEvent.click(button(name));

const expectNoQuestion = () =>
	waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

describe("unsaved changes", () => {
	it("asks before a navigation, and stays or goes on", async () => {
		const { go, expectAt } = await renderChanges([memo]);
		await go("/b");
		expect(question()).toHaveTextContent(
			"Your changes to the memo have not been saved.",
		);
		await answer("Keep editing");
		await expectNoQuestion();
		await expectAt("/a");

		await go("/b");
		await userEvent.keyboard("{Escape}");
		await expectNoQuestion();
		await expectAt("/a");

		await go("/b");
		await answer("Discard changes");
		await expectNoQuestion();
		await expectAt("/b");
	});

	it("asks once about all the changes", async () => {
		const discards = [vi.fn(), vi.fn(), vi.fn()];
		const { go, expectAt } = await renderChanges([
			{ ...memo, onDiscard: discards[0] },
			{ ...title, onDiscard: discards[1] },
			{ unsaved: false, target: "the date", onDiscard: discards[2] },
		]);
		await go("/b");
		expect(screen.getAllByRole("dialog")).toHaveLength(1);
		expect(question()).toHaveTextContent(
			"Your changes to the memo and the title have not been saved.",
		);
		await answer("Keep editing");
		await expectNoQuestion();
		expect(discards.map((f) => f.mock.calls.length)).toEqual([0, 0, 0]);

		await go("/b");
		await answer("Discard changes");
		await expectAt("/b");
		await expectNoQuestion();
		expect(discards.map((f) => f.mock.calls.length)).toEqual([1, 1, 0]);
	});

	it("asks only about what the navigation loses", async () => {
		const pane: Changes = {
			unsaved: true,
			target: "the pane",
			isLostBy: ({ current, next }) =>
				current.pathname !== next.pathname || "pane" in next.search,
		};
		const { go, show, expectAt } = await renderChanges([
			pane,
			{ ...title, isLostBy: () => false },
		]);
		await go("/a?other=1");
		await expectAt("/a?other=1");
		expect(screen.queryByRole("dialog")).toBeNull();
		await go("/a?pane=1");
		expect(question()).toHaveTextContent("Your changes to the pane have not");
		await answer("Keep editing");
		await expectNoQuestion();

		// By default, any navigation to another place loses the changes.
		show([memo]);
		await go("/a?other=1#end");
		await expectAt("/a?other=1#end");
		expect(screen.queryByRole("dialog")).toBeNull();
		await go("/a?other=2");
		expect(question()).toHaveTextContent("Your changes to the memo have not");
	});

	it("does not ask about changes put back or gone with their component", async () => {
		const { go, show, expectAt } = await renderChanges([memo, title]);
		show([{ ...memo, unsaved: false }]);
		await go("/b");
		await expectAt("/b");
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("does not ask about a navigation that ignores it", async () => {
		const { router, expectAt } = await renderChanges([memo]);
		await act(async () => {
			router.history.push("/b", undefined, { ignoreBlocker: true });
		});
		await expectAt("/b");
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("leaves navigations synchronous while nothing is unsaved", async () => {
		const { router } = await renderChanges([{ ...memo, unsaved: false }]);
		act(() => {
			router.history.push("/b");
			expect(router.history.location.pathname).toBe("/b");
		});
		await waitFor(() => expect(router.state.location.href).toBe("/b"));
	});

	describe("while saving", () => {
		const saving = (changes: Changes) => ({ ...changes, saving: true });
		const saved = (changes: Changes) => ({ ...changes, unsaved: false });

		it("cannot discard, and goes on once all is saved", async () => {
			const { go, show, expectAt } = await renderChanges([
				saving(memo),
				saving(title),
			]);
			await go("/b");
			expect(question()).toHaveTextContent(
				"Your changes to the memo and the title are still being saved.",
			);
			expect(button("Discard changes")).toBeDisabled();
			expect(button("Keep editing")).toBeEnabled();

			show([saved(memo), saving(title)]);
			expect(question()).toHaveTextContent(
				"Your changes to the title are still being saved.",
			);
			await expectAt("/a");
			show([saved(memo), saved(title)]);
			await expectAt("/b");
			await expectNoQuestion();
		});

		it("does not go on while other changes are unsaved", async () => {
			const { go, show, expectAt } = await renderChanges([saving(memo), title]);
			await go("/b");
			expect(question()).toHaveTextContent(
				"Your changes to the memo are still being saved, and those to the title have not been saved.",
			);
			expect(button("Discard changes")).toBeDisabled();
			show([saved(memo), title]);
			expect(question()).toHaveTextContent(
				"Your changes to the title have not been saved.",
			);
			expect(button("Discard changes")).toBeEnabled();
			await expectAt("/a");
			await answer("Discard changes");
			await expectAt("/b");
		});

		it("can discard again when saving fails", async () => {
			const { go, show, expectAt } = await renderChanges([saving(memo)]);
			await go("/b");
			show([memo]);
			expect(button("Discard changes")).toBeEnabled();
			await answer("Keep editing");
			await expectNoQuestion();
			await expectAt("/a");
		});
	});

	it("stays without a question when the changes asked about are gone", async () => {
		const { go, show, expectAt } = await renderChanges([memo]);
		await go("/b");
		expect(question()).toBeVisible();
		show([]);
		await expectNoQuestion();
		await expectAt("/a");
		await go("/b");
		await expectAt("/b");
	});

	it("goes on when the changes gone had been discarded before", async () => {
		const { go, show, expectAt } = await renderChanges([memo]);
		await go("/b");
		await answer("Discard changes");
		await expectAt("/b");
		// Still there, as while the next page loads.
		await go("/c");
		expect(question()).toBeVisible();
		show([]);
		await expectAt("/c");
		await expectNoQuestion();
	});

	describe("asked about by the page", () => {
		it("asks about the changes given, and tells the answer", async () => {
			const onDiscard = vi.fn();
			const { ask, expectAt } = await renderChanges([
				{ ...memo, onDiscard },
				title,
			]);
			const kept = await ask("the memo");
			expect(question()).toHaveTextContent(
				"Your changes to the memo have not been saved.",
			);
			expect(kept.answer).toBeNull();
			await answer("Keep editing");
			await waitFor(() => expect(kept.answer).toBe(false));
			await expectNoQuestion();
			expect(onDiscard).not.toHaveBeenCalled();

			const discarded = await ask("the memo", "the title");
			expect(question()).toHaveTextContent(
				"Your changes to the memo and the title have not been saved.",
			);
			await answer("Discard changes");
			await waitFor(() => expect(discarded.answer).toBe(true));
			await expectNoQuestion();
			expect(onDiscard).toHaveBeenCalledOnce();
			await expectAt("/a");
		});

		it("goes on without asking when they are not unsaved", async () => {
			const { ask, show } = await renderChanges([
				{ ...memo, unsaved: false },
				title,
			]);
			expect((await ask("the memo")).answer).toBe(true);
			expect(screen.queryByRole("dialog")).toBeNull();
			show([memo]);
			// Its component is gone.
			expect((await ask("the title")).answer).toBe(true);
			expect(screen.queryByRole("dialog")).toBeNull();
		});

		it("goes on once they are saved", async () => {
			const { ask, show } = await renderChanges([{ ...memo, saving: true }]);
			const asked = await ask("the memo");
			expect(button("Discard changes")).toBeDisabled();
			show([{ ...memo, unsaved: false }]);
			await waitFor(() => expect(asked.answer).toBe(true));
			await expectNoQuestion();
		});

		it("asks about a navigation instead when one comes meanwhile", async () => {
			const { ask, go, expectAt } = await renderChanges([memo, title]);
			for (const [name, href] of [
				["Keep editing", "/a"],
				["Discard changes", "/b"],
			] as const) {
				const asked = await ask("the memo");
				await go("/b");
				expect(screen.getAllByRole("dialog")).toHaveLength(1);
				expect(question()).toHaveTextContent("the memo and the title");
				await answer(name);
				await expectNoQuestion();
				await waitFor(() => expect(asked.answer).toBe(false));
				await expectAt(href);
			}
		});
	});

	describe("in a browser", () => {
		let history: RouterHistory | undefined;
		afterEach(() => {
			history?.destroy();
			window.history.replaceState(null, "", "/");
		});

		it("asks before the page is closed only while something is unsaved", async () => {
			window.history.replaceState(null, "", "/a");
			history = createBrowserHistory();
			const { show } = await renderChanges(
				[{ ...memo, isLostBy: () => false }],
				history,
			);
			const closing = () => {
				const event = new Event("beforeunload", { cancelable: true });
				window.dispatchEvent(event);
				return event.defaultPrevented;
			};
			expect(closing()).toBe(true);
			show([{ ...memo, unsaved: false }]);
			expect(closing()).toBe(false);
			show([memo]);
			expect(closing()).toBe(true);
			show([]);
			expect(closing()).toBe(false);
		});
	});
});
