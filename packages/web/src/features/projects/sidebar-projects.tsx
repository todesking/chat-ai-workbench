import { PROJECT_NAME_MAX_LENGTH } from "@caw/shared";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useMatchRoute } from "@tanstack/react-router";
import { cn } from "cn";
import { ChevronRight, Ellipsis, FolderClosed, Plus } from "lucide-react";
import { useState } from "react";
import { updateProject } from "../../api/mutations.ts";
import { conversationQuery, projectListQuery } from "../../api/queries.ts";
import type { Project } from "../../api/types.ts";
import { LoadError } from "../../components/common/load-error.tsx";
import { RenameDialog } from "../../components/common/rename-dialog.tsx";
import { Button } from "../../components/ui/button.tsx";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu.tsx";
import { DeleteProjectDialog } from "./delete-project-dialog.tsx";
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

function ProjectItem({
	project,
	open,
	onRename,
	onDelete,
}: {
	project: Project;
	open: boolean;
	onRename: (project: Project) => void;
	onDelete: (project: Project) => void;
}) {
	return (
		<li className="relative">
			<Link
				to="/p/$projectId"
				params={{ projectId: project.id }}
				className={cn(
					"flex items-center gap-2 rounded-md py-1.5 pr-8 pl-2 text-sm hover:bg-sidebar-accent",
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
			<DropdownMenu>
				<DropdownMenuTrigger asChild>
					<Button
						variant="ghost"
						size="icon-xs"
						className="absolute top-1/2 right-1 -translate-y-1/2"
						aria-label={`Actions for ${project.name}`}
					>
						<Ellipsis />
					</Button>
				</DropdownMenuTrigger>
				<DropdownMenuContent align="end">
					<DropdownMenuItem onSelect={() => onRename(project)}>
						Rename…
					</DropdownMenuItem>
					<DropdownMenuItem onSelect={() => onDelete(project)}>
						Delete
					</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>
		</li>
	);
}

function ProjectItems() {
	const projects = useQuery(projectListQuery);
	const openId = useOpenProjectId();
	const rename = useMutation(updateProject);
	const [renaming, setRenaming] = useState<Project | null>(null);
	const [deleting, setDeleting] = useState<Project | null>(null);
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
				{projects.data.map((project) => (
					<ProjectItem
						key={project.id}
						project={project}
						open={project.id === openId}
						onRename={setRenaming}
						onDelete={setDeleting}
					/>
				))}
			</ul>
			{renaming !== null && (
				<RenameDialog
					title="Rename project"
					description="Set the name of this project."
					label="Name"
					currentName={renaming.name}
					maxLength={PROJECT_NAME_MAX_LENGTH}
					onSave={(name) =>
						rename.mutateAsync({ id: renaming.id, patch: { name } })
					}
					onOpenChange={(open) => {
						if (!open) setRenaming(null);
					}}
				/>
			)}
			{deleting !== null && (
				<DeleteProjectDialog
					// As it is now: its conversations may change meanwhile.
					project={projects.data.find((p) => p.id === deleting.id) ?? deleting}
					shown={deleting.id === openId}
					onOpenChange={(open) => {
						if (!open) setDeleting(null);
					}}
				/>
			)}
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
