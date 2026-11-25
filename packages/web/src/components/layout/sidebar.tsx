import { useQuery } from "@tanstack/react-query";
import { Link, type LinkProps } from "@tanstack/react-router";
import {
	Activity,
	KeyRound,
	Layers,
	MessageSquarePlus,
	Settings,
	Trash2,
} from "lucide-react";
import type { ReactNode } from "react";
import { apiCall, client } from "../../lib/api.ts";
import { ConversationList } from "../conversations/conversation-list.tsx";
import { Button } from "../ui/button.tsx";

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
			<Button asChild>
				<Link to="/">
					<MessageSquarePlus />
					New chat
				</Link>
			</Button>
			<section
				aria-label="Conversations"
				className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto"
			>
				<ConversationList />
			</section>
			<nav aria-label="Logs" className="flex flex-col gap-1">
				<NavLink to="/generations">
					<Activity className="size-4" />
					Generations
				</NavLink>
			</nav>
			<nav aria-label="Settings" className="flex flex-col gap-1">
				<NavLink to="/settings/providers">
					<KeyRound className="size-4" />
					Providers
				</NavLink>
				<NavLink to="/settings/presets">
					<Layers className="size-4" />
					Presets
				</NavLink>
				<NavLink to="/settings/general">
					<Settings className="size-4" />
					General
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
