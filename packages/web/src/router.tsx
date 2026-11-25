import type { QueryClient } from "@tanstack/react-query";
import {
	createRootRouteWithContext,
	createRoute,
	createRouter,
	lazyRouteComponent,
	redirect,
} from "@tanstack/react-router";
import { AppLayout } from "./components/layout/app-layout.tsx";
import {
	type GenerationListSearch,
	validateGenerationListSearch,
} from "./lib/generation-list.ts";
import { HomePage } from "./routes/home.tsx";
import { NotFoundPage } from "./routes/not-found.tsx";

export type RouterContext = { queryClient: QueryClient };

const rootRoute = createRootRouteWithContext<RouterContext>()({
	component: AppLayout,
	notFoundComponent: NotFoundPage,
});

const indexRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/",
	component: HomePage,
});

export type ConversationSearch = { m?: string };

export function validateConversationSearch(
	search: Record<string, unknown>,
): ConversationSearch {
	const { m } = search;
	if (typeof m === "string" && m !== "") return { m };
	if (typeof m === "number") return { m: String(m) };
	return {};
}

const conversationRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/c/$conversationId",
	validateSearch: validateConversationSearch,
	// Split out with the Markdown renderer.
	component: lazyRouteComponent(
		() => import("./routes/conversation.tsx"),
		"ConversationRoute",
	),
});

const generationListRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/generations",
	validateSearch: validateGenerationListSearch,
	component: lazyRouteComponent(
		() => import("./routes/generations.tsx"),
		"GenerationsPage",
	),
});

const generationRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/generations/$generationId",
	component: lazyRouteComponent(
		() => import("./routes/generation.tsx"),
		"GenerationPage",
	),
});

// Settings pages are split out of the entry chunk.
const settingsRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/settings",
});

const settingsIndexRoute = createRoute({
	getParentRoute: () => settingsRoute,
	path: "/",
	beforeLoad: () => {
		throw redirect({ to: "/settings/providers" });
	},
});

const providersRoute = createRoute({
	getParentRoute: () => settingsRoute,
	path: "/providers",
	component: lazyRouteComponent(
		() => import("./routes/settings/providers.tsx"),
		"ProvidersPage",
	),
});

const presetsRoute = createRoute({
	getParentRoute: () => settingsRoute,
	path: "/presets",
	component: lazyRouteComponent(
		() => import("./routes/settings/presets.tsx"),
		"PresetsPage",
	),
});

const generalRoute = createRoute({
	getParentRoute: () => settingsRoute,
	path: "/general",
	component: lazyRouteComponent(
		() => import("./routes/settings/general.tsx"),
		"GeneralPage",
	),
});

const trashRoute = createRoute({
	getParentRoute: () => settingsRoute,
	path: "/trash",
	component: lazyRouteComponent(
		() => import("./routes/settings/trash.tsx"),
		"TrashPage",
	),
});

const routeTree = rootRoute.addChildren([
	indexRoute,
	conversationRoute,
	generationListRoute,
	generationRoute,
	settingsRoute.addChildren([
		settingsIndexRoute,
		providersRoute,
		presetsRoute,
		generalRoute,
		trashRoute,
	]),
]);

export function createAppRouter(
	queryClient: QueryClient,
	options: { history?: Parameters<typeof createRouter>[0]["history"] } = {},
) {
	return createRouter({
		routeTree,
		context: { queryClient },
		defaultPreload: "intent",
		...options,
	});
}

declare module "@tanstack/react-router" {
	interface Register {
		router: ReturnType<typeof createAppRouter>;
	}
	interface HistoryState {
		// Set when a generation is opened from the list, so that its page can
		// go back to the list with the same filters.
		generationListSearch?: GenerationListSearch;
	}
}
