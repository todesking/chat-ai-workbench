import { Outlet } from "@tanstack/react-router";
import { Toaster } from "../ui/sonner.tsx";
import { TooltipProvider } from "../ui/tooltip.tsx";
import { ConfigBanner } from "./config-banner.tsx";
import { Sidebar } from "./sidebar.tsx";

export function AppLayout() {
	return (
		<TooltipProvider>
			<div className="flex h-dvh flex-col overflow-hidden">
				<ConfigBanner />
				<div className="flex min-h-0 flex-1">
					<Sidebar />
					<main className="min-w-0 flex-1 overflow-y-auto">
						<Outlet />
					</main>
				</div>
			</div>
			<Toaster />
		</TooltipProvider>
	);
}
