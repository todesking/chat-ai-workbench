import { Outlet } from "@tanstack/react-router";
import { Sidebar } from "./sidebar.tsx";

export function AppLayout() {
	return (
		<div className="flex h-dvh overflow-hidden">
			<Sidebar />
			<main className="min-w-0 flex-1 overflow-y-auto">
				<Outlet />
			</main>
		</div>
	);
}
