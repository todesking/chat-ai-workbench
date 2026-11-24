import type { QueryClient } from "@tanstack/react-query";
import {
	createRootRouteWithContext,
	createRoute,
	createRouter,
	redirect,
} from "@tanstack/react-router";
import { AppLayout } from "./components/layout/app-layout.tsx";
import { ConversationPage } from "./routes/conversation.tsx";
import { HomePage } from "./routes/home.tsx";
import { NotFoundPage } from "./routes/not-found.tsx";
import { PresetsPage } from "./routes/settings/presets.tsx";
import { ProvidersPage } from "./routes/settings/providers.tsx";
import { TrashPage } from "./routes/settings/trash.tsx";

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
	component: function ConversationRoute() {
		const { conversationId } = conversationRoute.useParams();
		const { m } = conversationRoute.useSearch();
		return <ConversationPage conversationId={conversationId} messageId={m} />;
	},
});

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
	component: ProvidersPage,
});

const presetsRoute = createRoute({
	getParentRoute: () => settingsRoute,
	path: "/presets",
	component: PresetsPage,
});

const trashRoute = createRoute({
	getParentRoute: () => settingsRoute,
	path: "/trash",
	component: TrashPage,
});

const routeTree = rootRoute.addChildren([
	indexRoute,
	conversationRoute,
	settingsRoute.addChildren([
		settingsIndexRoute,
		providersRoute,
		presetsRoute,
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
}
