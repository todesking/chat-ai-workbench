import type { AppEvent } from "@caw/shared";
import {
	InfiniteQueryObserver,
	type QueryClient,
	type QueryKey,
	QueryObserver,
} from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { deferred } from "../test-utils.tsx";
import {
	type Change,
	changedQueries,
	invalidateChanged,
} from "./changed-queries.ts";
import { queryKeys } from "./queries.ts";
import { createQueryClient } from "./query-client.ts";

// One query of every kind, and another conversation, generation, provider and
// project.
const KEYS: Record<string, QueryKey> = {
	health: queryKeys.health,
	list: queryKeys.conversationList,
	trash: queryKeys.trash,
	c1: queryKeys.conversation("c1"),
	"c1 settings": queryKeys.effectiveSettings("c1", null),
	c2: queryKeys.conversation("c2"),
	"c2 settings": queryKeys.effectiveSettings("c2", "m"),
	generations: queryKeys.generationList({ status: "running" }),
	g1: queryKeys.generation("g1"),
	"g1 raw": queryKeys.generationRaw("g1", 0),
	"g1 context": queryKeys.generationContext("g1", 0),
	"g1 tokens": queryKeys.generationTokens("g1", 0, true, true),
	g2: queryKeys.generation("g2"),
	search: queryKeys.search("q"),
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
	"pr1 documents": queryKeys.projectDocuments("pr1"),
	"pr1 d1": queryKeys.projectDocument("pr1", "d1"),
	"pr1 chats": queryKeys.projectConversations("pr1"),
	pr2: queryKeys.project("pr2"),
	"pr2 chats": queryKeys.projectConversations("pr2"),
};

const LISTS = [
	"list",
	"trash",
	"pr1 chats",
	"pr2 chats",
	"projects",
	"project trash",
];

const CASES: Record<
	Change["type"],
	readonly (readonly [name: string, change: Change, names: string[]])[]
> = {
	conversation: [
		[
			"a conversation with its content",
			{ type: "conversation", id: "c1", detail: true },
			[...LISTS, "search", "pr1", "pr2", "c1", "c1 settings"],
		],
		[
			"a conversation in the lists only",
			{ type: "conversation", id: "c1", detail: false },
			[...LISTS, "search", "pr1", "pr2"],
		],
	],
	generation: [
		[
			"a generation",
			{ type: "generation", id: "g1", conversationId: "c1" },
			["generations", "g1", "g1 raw", "g1 context", "g1 tokens"],
		],
	],
	project: [
		[
			"a project",
			{ type: "project", projectId: "pr1" },
			[
				"projects",
				"project trash",
				"pr1",
				"pr1 documents",
				"pr1 d1",
				"c1 settings",
				"c2 settings",
			],
		],
	],
	"project-with-conversations": [
		[
			"a project with its conversations",
			{ type: "project-with-conversations", projectId: "pr1" },
			[
				...LISTS,
				"search",
				"c1",
				"c1 settings",
				"c2",
				"c2 settings",
				"pr1",
				"pr1 documents",
				"pr1 d1",
				"pr2",
			],
		],
	],
	config: [
		[
			"the configuration",
			{ type: "config" },
			[
				"status",
				"settings",
				"providers",
				"presets",
				"tools",
				"c1 settings",
				"c2 settings",
			],
		],
	],
	chatgpt: [
		["a ChatGPT sign-in", { type: "chatgpt", provider: "p" }, ["p chatgpt"]],
	],
};

let queryClient: QueryClient;

beforeEach(() => {
	queryClient = createQueryClient();
});

afterEach(() => {
	queryClient.clear();
});

describe("changedQueries", () => {
	it.each(Object.values(CASES).flat())("covers %s", (_, change, names) => {
		for (const queryKey of Object.values(KEYS)) {
			queryClient.setQueryData(queryKey, "data");
		}
		const cache = queryClient.getQueryCache();
		const changed = new Set(
			changedQueries(change).flatMap((filters) => cache.findAll(filters)),
		);
		const changedNames = Object.entries(KEYS).flatMap(([name, queryKey]) => {
			const query = cache.find({ queryKey });
			return query !== undefined && changed.has(query) ? [name] : [];
		});
		expect(changedNames.toSorted()).toEqual(names.toSorted());
	});
});

describe("invalidateChanged", () => {
	const events: AppEvent[] = [
		{ type: "conversation", id: "c1", detail: true },
		{ type: "conversation", id: "c1", detail: false },
		{ type: "project", projectId: "pr1" },
	];

	it("fetches the queries in use once, and marks the others as stale", async () => {
		const fetched: QueryKey[] = [];
		for (const queryKey of [
			queryKeys.conversationList,
			queryKeys.effectiveSettings("c1", null),
			queryKeys.generation("g1"),
		]) {
			new QueryObserver(queryClient, {
				queryKey,
				initialData: "data",
				staleTime: Number.POSITIVE_INFINITY,
				queryFn: () => {
					fetched.push(queryKey);
					return "data";
				},
			}).subscribe(() => {});
		}
		queryClient.setQueryData(queryKeys.conversation("c1"), "data");
		queryClient.setQueryData(queryKeys.conversation("c2"), "data");

		await invalidateChanged(queryClient, ...events);
		expect(fetched).toEqual([
			queryKeys.conversationList,
			queryKeys.effectiveSettings("c1", null),
		]);
		const stale = (id: string) =>
			queryClient.getQueryState(queryKeys.conversation(id))?.isInvalidated;
		expect(stale("c1")).toBe(true);
		expect(stale("c2")).toBe(false);
	});

	it("resolves once the queries have been fetched, even if that fails", async () => {
		const response = deferred();
		new QueryObserver(queryClient, {
			queryKey: queryKeys.trash,
			initialData: "data",
			staleTime: Number.POSITIVE_INFINITY,
			retry: false,
			queryFn: async () => {
				await response.promise;
				throw new Error("offline");
			},
		}).subscribe(() => {});
		let done = false;
		const refetch = invalidateChanged(queryClient, ...events).then(() => {
			done = true;
		});
		await Promise.resolve();
		expect(done).toBe(false);
		response.resolve();
		await refetch;
		expect(done).toBe(true);
	});

	it("keeps the next page that was loading, and fetches again after it", async () => {
		const nextPage = deferred();
		const fetched: number[] = [];
		const observer = new InfiniteQueryObserver(queryClient, {
			queryKey: queryKeys.trash,
			initialPageParam: 0,
			getNextPageParam: (_page: string, _pages, last: number) =>
				last === 0 ? 1 : undefined,
			queryFn: async ({ pageParam }) => {
				fetched.push(pageParam);
				if (fetched.length === 2) await nextPage.promise;
				return `page ${pageParam}`;
			},
		});
		observer.subscribe(() => {});
		await observer.refetch();
		fetched.length = 1;
		void observer.fetchNextPage();
		const refetch = invalidateChanged(queryClient, ...events);
		nextPage.resolve();
		await refetch;
		expect(fetched).toEqual([0, 1, 0, 1]);
		expect(observer.getCurrentResult().data?.pages).toEqual([
			"page 0",
			"page 1",
		]);
	});
});
