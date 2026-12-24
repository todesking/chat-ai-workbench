import { useQuery } from "@tanstack/react-query";
import { Link, useMatchRoute } from "@tanstack/react-router";
import { cn } from "cn";
import { ChevronRight, FolderClosed, Plus } from "lucide-react";
import { useState } from "react";
import { conversationQuery, projectListQuery } from "../../api/queries.ts";
import { LoadError } from "../../components/common/load-error.tsx";
import { Button } from "../../components/ui/button.tsx";
import { NewProjectDialog } from "./new-project-dialog.tsx";
import {
	PROJECTS_SECTION,
	readCollapsed,
	writeCollapsed,
} from "./sidebar-state.ts";

// The project shown: the open project page's, or the open conversation's.
function useOpenProjectId(): string | null {
	const matchRoute = useMatchRoute();
	const projectMatch = matchRoute({ to: "/p/$projectId", fuzzy: true });
	const conversationMatch = matchRoute({ to: "/c/$conversationId" });
	const conversationId =
		conversationMatch === false ? "" : conversationMatch.conversationId;
	// Read from the cache only: the conversation page fetches it.
	const conversationProject = useQuery({
		...conversationQuery(conversationId),
		enabled: false,
		select: (conversation) => conversation.projectId,
	});
	if (projectMatch !== false) return projectMatch.projectId;
	if (conversationId === "") return null;
	return conversationProject.data ?? null;
}

function ProjectItems() {
	const projects = useQuery(projectListQuery);
	const openId = useOpenProjectId();
	if (projects.isPending) {
		return <p className="px-2 text-xs text-muted-foreground">Loading...</p>;
	}
	const loadError = (
		<LoadError
			message="Failed to load projects"
			error={projects.error}
			className="px-2 text-xs"
		/>
	);
	if (projects.data === undefined) return loadError;
	if (projects.data.length === 0) {
		return (
			<>
				{loadError}
				<p className="px-2 text-xs text-muted-foreground">No projects yet</p>
			</>
		);
	}
	return (
		<>
			{loadError}
			<ul className="flex max-h-48 flex-col gap-0.5 overflow-y-auto">
				{projects.data.map((project) => {
					const open = project.id === openId;
					return (
						<li key={project.id}>
							<Link
								to="/p/$projectId"
								params={{ projectId: project.id }}
								className={cn(
									"flex items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-sidebar-accent",
									open && "bg-sidebar-accent font-medium",
								)}
								// The project page's link is current on its own; a
								// conversation in the project is a place inside it.
								aria-current={open ? "location" : undefined}
								title={project.name}
							>
								<FolderClosed
									aria-hidden
									className="size-4 shrink-0 text-muted-foreground"
								/>
								<span className="min-w-0 flex-1 truncate">{project.name}</span>
							</Link>
						</li>
					);
				})}
			</ul>
		</>
	);
}

export function SidebarProjects() {
	const [collapsed, setCollapsed] = useState(() =>
		readCollapsed(PROJECTS_SECTION),
	);
	const [creating, setCreating] = useState(false);
	const toggle = () => {
		writeCollapsed(PROJECTS_SECTION, !collapsed);
		setCollapsed(!collapsed);
	};
	return (
		<section aria-label="Projects" className="flex flex-col gap-1">
			<div className="flex items-center justify-between gap-1">
				<Button
					variant="ghost"
					size="xs"
					className="text-muted-foreground aria-expanded:not-hover:bg-transparent aria-expanded:not-hover:text-muted-foreground"
					aria-expanded={!collapsed}
					onClick={toggle}
				>
					<ChevronRight
						aria-hidden
						className={cn("transition-transform", !collapsed && "rotate-90")}
					/>
					Projects
				</Button>
				<Button
					variant="ghost"
					size="icon-xs"
					aria-label="New project"
					title="New project"
					onClick={() => setCreating(true)}
				>
					<Plus />
				</Button>
			</div>
			{!collapsed && <ProjectItems />}
			{creating && <NewProjectDialog onOpenChange={setCreating} />}
		</section>
	);
}
