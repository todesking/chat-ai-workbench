import { Outlet } from "@tanstack/react-router";
import { useRef } from "react";
import { Toaster } from "../ui/sonner.tsx";
import { TooltipProvider } from "../ui/tooltip.tsx";
import { ConfigBanner } from "./config-banner.tsx";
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
	return (
		<TooltipProvider>
			<div className="flex h-dvh flex-col overflow-hidden">
				<ConfigBanner />
				<div className="flex min-h-0 flex-1">
					<Sidebar />
					<main
						ref={main}
						id={MAIN_ID}
						className="min-w-0 flex-1 overflow-y-auto"
					>
						<Outlet />
					</main>
				</div>
			</div>
			<Toaster />
		</TooltipProvider>
	);
}
