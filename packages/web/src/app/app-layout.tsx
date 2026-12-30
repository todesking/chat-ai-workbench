import { Outlet, useRouterState } from "@tanstack/react-router";
import { Menu } from "lucide-react";
import { type MouseEvent, useEffect, useRef, useState } from "react";
import { UnsavedChangesProvider } from "../components/common/unsaved-changes.tsx";
import { Button } from "../components/ui/button.tsx";
import { Sheet, SheetContent, SheetTitle } from "../components/ui/sheet.tsx";
import { Toaster } from "../components/ui/sonner.tsx";
import { TooltipProvider } from "../components/ui/tooltip.tsx";
import { ConversationActionsProvider } from "../features/conversations/conversation-actions.tsx";
import { ProjectActionsProvider } from "../features/projects/project-actions.tsx";
import { APP_NAME } from "../lib/document-title.ts";
import { fitAboveKeyboard } from "../lib/fit-above-keyboard.ts";
import { SIDEBAR_INLINE_QUERY, useMediaQuery } from "../lib/use-media-query.ts";
import { ConfigBanner } from "./config-banner.tsx";
import { ResizableSidebar } from "./resizable-sidebar.tsx";
import { Sidebar } from "./sidebar.tsx";
import { useAppEvents } from "./use-app-events.ts";
import {
	MAIN_ID,
	useMainScrollRestoration,
} from "./use-main-scroll-restoration.ts";

export function AppLayout() {
	const main = useRef<HTMLElement | null>(null);
	useMainScrollRestoration(main);
	useAppEvents();
	const inline = useMediaQuery(SIDEBAR_INLINE_QUERY);
	return (
		<TooltipProvider>
			<UnsavedChangesProvider>
				<ProjectActionsProvider>
					<ConversationActionsProvider>
						<div
							ref={fitAboveKeyboard}
							className="flex h-dvh flex-col overflow-hidden"
						>
							<ConfigBanner />
							{/* The sidebar is another element, made anew, once the width
							    passes the limit. Keep dialogs and input worth keeping out
							    of it, in the providers above. */}
							{!inline && <NarrowHeader />}
							<div className="flex min-h-0 flex-1">
								{inline && (
									<ResizableSidebar>
										<Sidebar />
									</ResizableSidebar>
								)}
								<main
									ref={main}
									id={MAIN_ID}
									className="min-w-0 flex-1 overflow-y-auto contain-scrolling"
								>
									<Outlet />
								</main>
							</div>
						</div>
					</ConversationActionsProvider>
				</ProjectActionsProvider>
			</UnsavedChangesProvider>
			<Toaster />
		</TooltipProvider>
	);
}

// The strip above the page on narrow screens, opening the sidebar in a sheet.
// Unmounted (so closed) once the screen is wide enough for the inline sidebar.
function NarrowHeader() {
	const [open, setOpen] = useState(false);
	const location = useRouterState({ select: (state) => state.location.href });

	// biome-ignore lint/correctness/useExhaustiveDependencies: closes on navigation
	useEffect(() => {
		setOpen(false);
	}, [location]);

	// A link to the page already shown changes no location.
	const closeOnLink = (event: MouseEvent) => {
		if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
			return;
		}
		if (event.target instanceof Element && event.target.closest("a[href]")) {
			setOpen(false);
		}
	};

	return (
		<header className="flex shrink-0 items-center gap-2 border-b border-border px-2 py-1">
			<Button
				variant="ghost"
				size="icon-sm"
				aria-label="Open sidebar"
				onClick={() => setOpen(true)}
			>
				<Menu />
			</Button>
			<span className="truncate text-sm font-medium">{APP_NAME}</span>
			<Sheet open={open} onOpenChange={setOpen}>
				<SheetContent
					side="left"
					aria-describedby={undefined}
					className="gap-0 bg-sidebar p-0"
					onClick={closeOnLink}
				>
					<SheetTitle className="sr-only">Sidebar</SheetTitle>
					<p className="flex h-12 shrink-0 items-center px-3 text-sm font-medium text-sidebar-foreground">
						{APP_NAME}
					</p>
					<Sidebar className="min-h-0 flex-1 border-r-0 pt-0" />
				</SheetContent>
			</Sheet>
		</header>
	);
}
