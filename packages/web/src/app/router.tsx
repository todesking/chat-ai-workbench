import type { QueryClient } from "@tanstack/react-query";
import {
	createRootRouteWithContext,
	createRoute,
	createRouter,
	lazyRouteComponent,
	redirect,
} from "@tanstack/react-router";
import {
	type GenerationListSearch,
	validateGenerationListSearch,
} from "../api/generation-list.ts";
import { validateConversationSearch } from "../features/chat/conversation-search.ts";
import { HomePage } from "../features/chat/home-page.tsx";
import { validateProjectSearch } from "../features/projects/project-search.ts";
import { validateSearchPageSearch } from "../features/search/search-links.ts";
import { forgetChosenField } from "../lib/chosen-field.ts";
import { AppLayout } from "./app-layout.tsx";
import { NotFoundPage } from "./not-found.tsx";
import { SettingsLayout } from "./settings-layout.tsx";
import { MAIN_ID } from "./use-main-scroll-restoration.ts";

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
		() => import("./conversation-route.tsx"),
		"ConversationRoute",
	),
});

const projectRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/p/$projectId",
	validateSearch: validateProjectSearch,
	component: lazyRouteComponent(
		() => import("../features/projects/project-page.tsx"),
		"ProjectRoute",
	),
});

const projectDocumentRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/p/$projectId/documents/$documentId",
	component: lazyRouteComponent(
		() => import("../features/projects/project-document-page.tsx"),
		"ProjectDocumentRoute",
	),
});

const generationListRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/generations",
	validateSearch: validateGenerationListSearch,
	component: lazyRouteComponent(
		() => import("../features/generations/generations-page.tsx"),
		"GenerationsPage",
	),
});

const searchRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/search",
	validateSearch: validateSearchPageSearch,
	component: lazyRouteComponent(
		() => import("../features/search/search-page.tsx"),
		"SearchPage",
	),
});

const generationRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/generations/$generationId",
	component: lazyRouteComponent(
		() => import("../features/generations/generation-page.tsx"),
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
		() => import("../features/settings/providers-page.tsx"),
		"ProvidersPage",
	),
});

const presetsRoute = createRoute({
	getParentRoute: () => settingsRoute,
	path: "/presets",
	component: lazyRouteComponent(
		() => import("../features/settings/presets-page.tsx"),
		"PresetsPage",
	),
});

const toolsRoute = createRoute({
	getParentRoute: () => settingsRoute,
	path: "/tools",
	component: lazyRouteComponent(
		() => import("../features/settings/tools-page.tsx"),
		"ToolsPage",
	),
});

const generalRoute = createRoute({
	getParentRoute: () => settingsRoute,
	path: "/general",
	component: lazyRouteComponent(
		() => import("../features/settings/general-page.tsx"),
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
		() => import("../features/trash/trash-page.tsx"),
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
	const router = createRouter({
		routeTree,
		context: { queryClient },
		defaultPreload: "intent",
		// The router's own scroll restoration stays off, as it would also move the
		// sidebar and the threads; see useMainScrollRestoration.
		scrollToTopSelectors: [`#${MAIN_ID}`],
		...options,
	});
	router.subscribe("onBeforeNavigate", ({ pathChanged }) => {
		if (pathChanged) forgetChosenField();
	});
	return router;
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
