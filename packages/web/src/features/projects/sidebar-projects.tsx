import { PROJECT_NAME_MAX_LENGTH } from "@caw/shared";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { cn } from "cn";
import { ChevronRight, Ellipsis, FolderClosed, Plus } from "lucide-react";
import { useState } from "react";
import { updateProject } from "../../api/mutations.ts";
import { projectListQuery } from "../../api/queries.ts";
import type { Project } from "../../api/types.ts";
import { useAppMutation } from "../../api/use-app-mutation.ts";
import { IconTooltip } from "../../components/common/icon-tooltip.tsx";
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
import { useOpenProjectId } from "./open-project.ts";
import {
	PROJECTS_SECTION,
	readCollapsed,
	writeCollapsed,
} from "./sidebar-state.ts";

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
				<DropdownMenuContent align="start">
					<DropdownMenuItem onSelect={() => onRename(project)}>
						Rename…
					</DropdownMenuItem>
					<DropdownMenuItem
						variant="destructive"
						onSelect={() => onDelete(project)}
					>
						Delete…
					</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>
		</li>
	);
}

function ProjectItems({
	onRename,
	onDelete,
}: {
	onRename: (project: Project) => void;
	onDelete: (project: Project) => void;
}) {
	const projects = useQuery(projectListQuery);
	const openId = useOpenProjectId();
	if (projects.isPending) {
		return <p className="px-2 text-xs text-muted-foreground">Loading...</p>;
	}
	const loadError = (
		<LoadError
			message="Could not load projects"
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
						onRename={onRename}
						onDelete={onDelete}
					/>
				))}
			</ul>
		</>
	);
}

// The list with the dialogs its menus open, which stay whatever the list shows.
function ProjectList() {
	const projects = useQuery(projectListQuery);
	const rename = useAppMutation({
		...updateProject,
		// The dialog tells of errors.
		failureTitle: null,
	});
	const [renaming, setRenaming] = useState<Project | null>(null);
	const [deleting, setDeleting] = useState<Project | null>(null);
	return (
		<>
			<ProjectItems onRename={setRenaming} onDelete={setDeleting} />
			{renaming !== null && (
				<RenameDialog
					title="Rename project"
					description="Set the name of this project."
					label="Name"
					currentName={renaming.name}
					maxLength={PROJECT_NAME_MAX_LENGTH}
					failureTitle={`Could not rename the project "${renaming.name}"`}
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
					project={projects.data?.find((p) => p.id === deleting.id) ?? deleting}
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
				<IconTooltip label="New project">
					<Button
						variant="ghost"
						size="icon-xs"
						aria-label="New project"
						onClick={() => setCreating(true)}
					>
						<Plus />
					</Button>
				</IconTooltip>
			</div>
			{!collapsed && <ProjectList />}
			{creating && <NewProjectDialog onOpenChange={setCreating} />}
		</section>
	);
}
