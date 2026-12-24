import type { QueryClient } from "@tanstack/react-query";
import {
	createRootRouteWithContext,
	createRoute,
	createRouter,
	lazyRouteComponent,
	redirect,
} from "@tanstack/react-router";
import { AppLayout } from "./components/layout/app-layout.tsx";
import { SettingsLayout } from "./components/layout/settings-layout.tsx";
import { MAIN_ID } from "./components/layout/use-main-scroll-restoration.ts";
import { validateConversationSearch } from "./lib/conversation-search.ts";
import {
	type GenerationListSearch,
	validateGenerationListSearch,
} from "./lib/generation-list.ts";
import { validateProjectSearch } from "./lib/project-search.ts";
import { validateSearchPageSearch } from "./lib/search-page.ts";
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

const projectRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/p/$projectId",
	validateSearch: validateProjectSearch,
	component: lazyRouteComponent(
		() => import("./routes/project.tsx"),
		"ProjectRoute",
	),
});

const projectDocumentRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/p/$projectId/documents/$documentId",
	component: lazyRouteComponent(
		() => import("./routes/project-document.tsx"),
		"ProjectDocumentRoute",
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

const searchRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/search",
	validateSearch: validateSearchPageSearch,
	component: lazyRouteComponent(
		() => import("./routes/search.tsx"),
		"SearchPage",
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
	component: SettingsLayout,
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

const toolsRoute = createRoute({
	getParentRoute: () => settingsRoute,
	path: "/tools",
	component: lazyRouteComponent(
		() => import("./routes/settings/tools.tsx"),
		"ToolsPage",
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

// The trash page used to be a settings page.
const settingsTrashRoute = createRoute({
	getParentRoute: () => settingsRoute,
	path: "/trash",
	beforeLoad: () => {
		throw redirect({ to: "/trash" });
	},
});

const trashRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/trash",
	component: lazyRouteComponent(
		() => import("./routes/trash.tsx"),
		"TrashPage",
	),
});

const routeTree = rootRoute.addChildren([
	indexRoute,
	conversationRoute,
	projectRoute,
	projectDocumentRoute,
	searchRoute,
	generationListRoute,
	generationRoute,
	trashRoute,
	settingsRoute.addChildren([
		settingsIndexRoute,
		providersRoute,
		presetsRoute,
		toolsRoute,
		generalRoute,
		settingsTrashRoute,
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
		// The router's own scroll restoration stays off, as it would also move the
		// sidebar and the threads; see useMainScrollRestoration.
		scrollToTopSelectors: [`#${MAIN_ID}`],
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
