import { useQuery } from "@tanstack/react-query";
import {
	Link,
	type LinkProps,
	useMatch,
	useNavigate,
} from "@tanstack/react-router";
import {
	Activity,
	KeyRound,
	Layers,
	MessageSquarePlus,
	Search,
	Settings,
	Trash2,
	Wrench,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { apiCall, client } from "../../lib/api.ts";
import { validateSearchPageSearch } from "../../lib/search-page.ts";
import { ConversationList } from "../conversations/conversation-list.tsx";
import { SidebarProjects } from "../projects/sidebar-projects.tsx";
import { Button } from "../ui/button.tsx";
import { Input } from "../ui/input.tsx";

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

// Opens the search page on Enter, and shows the page's query while it is open.
function SidebarSearch() {
	const navigate = useNavigate();
	const pageQuery = useMatch({
		from: "/search",
		shouldThrow: false,
		select: (match) => validateSearchPageSearch(match.search).q ?? "",
	});
	const [value, setValue] = useState(pageQuery ?? "");

	useEffect(() => {
		setValue(pageQuery ?? "");
	}, [pageQuery]);

	return (
		<search>
			<form
				className="relative"
				onSubmit={(event) => {
					event.preventDefault();
					if (value.trim() === "") return;
					void navigate({ to: "/search", search: { q: value } });
				}}
			>
				<Search
					aria-hidden
					className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
				/>
				<Input
					type="search"
					aria-label="Search conversations"
					placeholder="Search"
					className="pl-8"
					value={value}
					onChange={(event) => setValue(event.target.value)}
				/>
			</form>
		</search>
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
			<SidebarSearch />
			<SidebarProjects />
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
				<NavLink to="/settings/tools">
					<Wrench className="size-4" />
					Tools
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
