import { useQuery } from "@tanstack/react-query";
import { Link, type LinkProps } from "@tanstack/react-router";
import { KeyRound, Layers, MessageSquarePlus, Trash2 } from "lucide-react";
import type { ReactNode } from "react";
import { apiCall, client } from "../../lib/api.ts";

function NavLink({
	to,
	children,
}: {
	to: LinkProps["to"];
	children: ReactNode;
}) {
	return (
		<Link
			to={to}
			className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-sidebar-accent"
			activeProps={{ className: "bg-sidebar-accent font-medium" }}
		>
			{children}
		</Link>
	);
}

function ServerStatus() {
	const health = useQuery({
		queryKey: ["health"],
		queryFn: () => apiCall(client.api.health.$get()),
	});
	const label = health.isPending
		? "Connecting..."
		: health.isError
			? `Server unavailable: ${health.error.message}`
			: "Server connected";
	return (
		<p className="truncate px-2 text-xs text-muted-foreground" title={label}>
			{label}
		</p>
	);
}

export function Sidebar() {
	return (
		<aside className="flex w-64 shrink-0 flex-col gap-4 border-r border-sidebar-border bg-sidebar p-3 text-sidebar-foreground">
			<Link
				to="/"
				className="flex items-center justify-center gap-2 rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90"
			>
				<MessageSquarePlus className="size-4" />
				New chat
			</Link>
			<section
				aria-label="Conversations"
				className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto"
			>
				<p className="px-2 text-xs text-muted-foreground">
					No conversations yet
				</p>
			</section>
			<nav aria-label="Settings" className="flex flex-col gap-1">
				<NavLink to="/settings/providers">
					<KeyRound className="size-4" />
					Providers
				</NavLink>
				<NavLink to="/settings/presets">
					<Layers className="size-4" />
					Presets
				</NavLink>
				<NavLink to="/settings/trash">
					<Trash2 className="size-4" />
					Trash
				</NavLink>
			</nav>
			<ServerStatus />
		</aside>
	);
}
