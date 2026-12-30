import { useQuery } from "@tanstack/react-query";
import {
	Link,
	type LinkProps,
	useMatch,
	useNavigate,
} from "@tanstack/react-router";
import { cn } from "cn";
import {
	Activity,
	MessageSquarePlus,
	Search,
	Settings,
	Trash2,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { healthQuery } from "../api/queries.ts";
import { FadingSection } from "../components/common/fading-section.tsx";
import { Button } from "../components/ui/button.tsx";
import { Input } from "../components/ui/input.tsx";
import { ConversationList } from "../features/conversations/conversation-list.tsx";
import { SidebarProjects } from "../features/projects/sidebar-projects.tsx";
import { validateSearchPageSearch } from "../features/search/search-links.ts";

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
	const health = useQuery(healthQuery);
	const label = health.isPending
		? "Connecting…"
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

export function Sidebar({ className }: { className?: string }) {
	return (
		<aside
			className={cn(
				"flex w-full shrink-0 flex-col gap-4 border-r border-sidebar-border bg-sidebar p-3 text-sidebar-foreground",
				className,
			)}
		>
			<Button asChild>
				<Link to="/">
					<MessageSquarePlus />
					New chat
				</Link>
			</Button>
			<div className="flex min-h-0 flex-1 flex-col gap-2">
				<SidebarSearch />
				<SidebarProjects />
				<FadingSection label="Conversations" stickyHeadings className="flex-1">
					<ConversationList />
				</FadingSection>
				<nav aria-label="Pages" className="flex flex-col gap-1">
					<NavLink to="/generations">
						<Activity className="size-4" />
						Generations
					</NavLink>
					<NavLink to="/settings">
						<Settings className="size-4" />
						Settings
					</NavLink>
					<NavLink to="/trash">
						<Trash2 className="size-4" />
						Trash
					</NavLink>
				</nav>
			</div>
			<ServerStatus />
		</aside>
	);
}
