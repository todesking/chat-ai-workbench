import { Outlet } from "@tanstack/react-router";
import { Toaster } from "../ui/sonner.tsx";
import { TooltipProvider } from "../ui/tooltip.tsx";
import { Sidebar } from "./sidebar.tsx";

export function AppLayout() {
	return (
		<TooltipProvider>
			<div className="flex h-dvh overflow-hidden">
				<Sidebar />
				<main className="min-w-0 flex-1 overflow-y-auto">
					<Outlet />
				</main>
			</div>
			<Toaster />
		</TooltipProvider>
	);
}
