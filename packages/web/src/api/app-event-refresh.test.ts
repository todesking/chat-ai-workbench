import {
	MutationObserver,
	type QueryClient,
	type QueryKey,
	QueryObserver,
} from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	type AppEventRefresher,
	conversationScope,
	createAppEventRefresher,
	REFRESH_DELAY_MS,
} from "./app-event-refresh.ts";
import { queryKeys } from "./queries.ts";
import { createQueryClient } from "./query-client.ts";

const SHOWN = {
	health: queryKeys.health,
	list: queryKeys.conversationList,
	trash: queryKeys.trash,
	search: queryKeys.search("q"),
	c1: queryKeys.conversation("c1"),
	"c1 settings": queryKeys.effectiveSettings("c1", null),
	c2: queryKeys.conversation("c2"),
	generations: queryKeys.generationList({ status: "running" }),
	g1: queryKeys.generation("g1"),
	"g1 raw": queryKeys.generationRaw("g1", 0),
	g2: queryKeys.generation("g2"),
	status: queryKeys.configStatus,
	settings: queryKeys.appSettings,
	providers: queryKeys.providers,
	presets: queryKeys.presets,
	tools: queryKeys.tools,
	"p models": queryKeys.providerModels("p"),
	"p chatgpt": queryKeys.chatgptStatus("p"),
	"q chatgpt": queryKeys.chatgptStatus("q"),
	blob: queryKeys.blobText("hash"),
	projects: queryKeys.projectList,
	"project trash": queryKeys.projectTrash,
	pr1: queryKeys.project("pr1"),
	pr2: queryKeys.project("pr2"),
	"pr1 chats": queryKeys.projectConversations("pr1"),
	"pr1 documents": queryKeys.projectDocuments("pr1"),
	"pr1 d1": queryKeys.projectDocument("pr1", "d1"),
	"pr2 documents": queryKeys.projectDocuments("pr2"),
} satisfies Record<string, QueryKey>;

const EVERYTHING = [
	"health",
	"list",
	"trash",
	"search",
	"c1",
	"c1 settings",
	"c2",
	"generations",
	"status",
	"settings",
	"providers",
	"presets",
	"tools",
	"p chatgpt",
	"q chatgpt",
	"projects",
	"project trash",
	"pr1",
	"pr2",
	"pr1 chats",
	"pr1 documents",
	"pr1 d1",
	"pr2 documents",
];

describe("createAppEventRefresher", () => {
	let queryClient: QueryClient;
	let refresher: AppEventRefresher;
	// The names of the queries fetched, in order.
	let fetched: string[];

	beforeEach(async () => {
		vi.useFakeTimers();
		queryClient = createQueryClient();
		refresher = createAppEventRefresher(queryClient);
		fetched = [];
		for (const [name, queryKey] of Object.entries(SHOWN)) {
			new QueryObserver(queryClient, {
				queryKey,
				queryFn: () => {
					fetched.push(name);
					return name;
				},
			}).subscribe(() => {});
		}
		await vi.advanceTimersByTimeAsync(0);
		fetched = [];
	});

	afterEach(() => {
		refresher.dispose();
		queryClient.clear();
		vi.useRealTimers();
	});

	const settle = () => vi.advanceTimersByTimeAsync(REFRESH_DELAY_MS);

	it.each([
		[
			"the lists and the conversation when its content changed",
			{ type: "conversation", id: "c1", detail: true },
			[
				"list",
				"trash",
				"search",
				"pr1 chats",
				"projects",
				"project trash",
				"pr1",
				"pr2",
				"c1",
				"c1 settings",
			],
		],
		[
			"only the lists when the conversation was seen",
			{ type: "conversation", id: "c1", detail: false },
			[
				"list",
				"trash",
				"search",
				"pr1 chats",
				"projects",
				"project trash",
				"pr1",
				"pr2",
			],
		],
		[
			"the project list and the project with its documents",
			{ type: "project", projectId: "pr1" },
			[
				"projects",
				"project trash",
				"pr1",
				"pr1 documents",
				"pr1 d1",
				"c1 settings",
			],
		],
		[
			"the generation lists and the generation",
			{ type: "generation", id: "g1", conversationId: "c1" },
			["generations", "g1", "g1 raw"],
		],
		[
			"what comes from config.json",
			{ type: "config" },
			["status", "settings", "providers", "presets", "tools", "c1 settings"],
		],
		[
			"the provider's sign-in",
			{ type: "chatgpt", provider: "p" },
			["p chatgpt"],
		],
	] as const)("fetches %s", async (_, event, expected) => {
		refresher.onEvent(event);
		await settle();
		expect(fetched.toSorted()).toEqual(expected.toSorted());
	});

	it("handles events that come close together at once", async () => {
		refresher.onEvent({ type: "generation", id: "g1", conversationId: "c1" });
		refresher.onEvent({ type: "conversation", id: "c1", detail: true });
		await vi.advanceTimersByTimeAsync(REFRESH_DELAY_MS - 1);
		refresher.onEvent({ type: "conversation", id: "c1", detail: false });
		refresher.onEvent({ type: "conversation", id: "c2", detail: true });
		expect(fetched).toEqual([]);
		await vi.advanceTimersByTimeAsync(1);
		const expected = [
			"list",
			"trash",
			"search",
			"pr1 chats",
			"projects",
			"project trash",
			"pr1",
			"pr2",
			"c1",
			"c1 settings",
			"c2",
			"generations",
			"g1",
			"g1 raw",
		];
		expect(fetched.toSorted()).toEqual(expected.toSorted());

		await settle();
		expect(fetched).toHaveLength(expected.length);
		refresher.onEvent({ type: "chatgpt", provider: "q" });
		await settle();
		expect(fetched.slice(expected.length)).toEqual(["q chatgpt"]);
	});

	it("fetches everything but models, blobs and generations on refreshAll", async () => {
		refresher.onEvent({ type: "generation", id: "g1", conversationId: "c1" });
		refresher.refreshAll();
		await settle();
		expect(fetched.toSorted()).toEqual(EVERYTHING.toSorted());
	});

	it("fetches a conversation only once its queued changes have settled", async () => {
		const release: (() => void)[] = [];
		const change = () =>
			void new MutationObserver(queryClient, {
				scope: conversationScope("c1"),
				mutationFn: () =>
					new Promise<void>((resolve) => {
						release.push(resolve);
					}),
			}).mutate();
		change();
		change();
		await vi.advanceTimersByTimeAsync(0);
		refresher.onEvent({ type: "conversation", id: "c1", detail: true });
		refresher.onEvent({ type: "conversation", id: "c2", detail: true });
		await settle();
		expect(fetched.toSorted()).toEqual([
			"c2",
			"list",
			"pr1",
			"pr1 chats",
			"pr2",
			"project trash",
			"projects",
			"search",
			"trash",
		]);
		refresher.refreshAll();
		await settle();
		expect(fetched).not.toContain("c1");

		release[0]?.();
		await vi.advanceTimersByTimeAsync(0);
		expect(release).toHaveLength(2);
		expect(fetched).not.toContain("c1");

		release[1]?.();
		await vi.advanceTimersByTimeAsync(0);
		expect(fetched.filter((name) => name === "c1")).toHaveLength(1);
		// Fetched at once from then on.
		refresher.onEvent({ type: "conversation", id: "c1", detail: true });
		await settle();
		expect(fetched.filter((name) => name === "c1")).toHaveLength(2);
	});

	it("fetches again after a first load that was running", async () => {
		const loads: ((value: string) => void)[] = [];
		const observer = new QueryObserver(queryClient, {
			queryKey: queryKeys.conversation("c3"),
			queryFn: () =>
				new Promise<string>((resolve) => {
					loads.push(resolve);
				}),
		});
		observer.subscribe(() => {});
		refresher.onEvent({ type: "conversation", id: "c3", detail: true });
		await settle();
		expect(loads).toHaveLength(1);
		loads[0]?.("before");
		await vi.advanceTimersByTimeAsync(0);
		expect(observer.getCurrentResult().data).toBe("before");
		expect(loads).toHaveLength(2);
		loads[1]?.("after");
		await vi.advanceTimersByTimeAsync(0);
		expect(observer.getCurrentResult().data).toBe("after");
		expect(loads).toHaveLength(2);
	});

	it("does nothing after being disposed of", async () => {
		refresher.onEvent({ type: "config" });
		refresher.dispose();
		await settle();
		expect(fetched).toEqual([]);
	});
});
