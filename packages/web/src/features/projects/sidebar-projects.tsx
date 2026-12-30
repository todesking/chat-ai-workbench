import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { cn } from "cn";
import { ChevronRight, FolderClosed, Plus } from "lucide-react";
import { useState } from "react";
import { projectListQuery } from "../../api/queries.ts";
import type { Project } from "../../api/types.ts";
import { FadingSection } from "../../components/common/fading-section.tsx";
import { IconTooltip } from "../../components/common/icon-tooltip.tsx";
import { LoadError } from "../../components/common/load-error.tsx";
import { MenuRow } from "../../components/common/menu-row.tsx";
import { Button } from "../../components/ui/button.tsx";
import { DropdownMenuItem } from "../../components/ui/dropdown-menu.tsx";
import { useOpenProjectId } from "./open-project.ts";
import { useProjectActions } from "./project-actions.tsx";
import {
	PROJECTS_SECTION,
	readCollapsed,
	writeCollapsed,
} from "./sidebar-state.ts";

function ProjectItem({ project, open }: { project: Project; open: boolean }) {
	const actions = useProjectActions();
	return (
		<MenuRow
			label={`Actions for ${project.name}`}
			menu={
				<>
					<DropdownMenuItem onSelect={() => actions.rename(project)}>
						Rename…
					</DropdownMenuItem>
					<DropdownMenuItem
						variant="destructive"
						onSelect={() => actions.remove(project)}
					>
						Delete…
					</DropdownMenuItem>
				</>
			}
		>
			<Link
				to="/p/$projectId"
				params={{ projectId: project.id }}
				className={cn(
					"flex items-center gap-2 rounded-md px-2 py-1.5 text-sm",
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
		</MenuRow>
	);
}

function ProjectList() {
	const projects = useQuery(projectListQuery);
	const openId = useOpenProjectId();
	if (projects.isPending) {
		return <p className="px-2 text-xs text-muted-foreground">Loading…</p>;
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
			<FadingSection className="max-h-48">
				<ul className="flex flex-col gap-0.5">
					{projects.data.map((project) => (
						<ProjectItem
							key={project.id}
							project={project}
							open={project.id === openId}
						/>
					))}
				</ul>
			</FadingSection>
		</>
	);
}

export function SidebarProjects() {
	const [collapsed, setCollapsed] = useState(() =>
		readCollapsed(PROJECTS_SECTION),
	);
	const { create } = useProjectActions();
	const toggle = () => {
		writeCollapsed(PROJECTS_SECTION, !collapsed);
		setCollapsed(!collapsed);
	};
	return (
		<section aria-label="Projects" className="flex flex-col gap-1">
			<div className="flex items-center">
				<Button
					variant="ghost"
					size="xs"
					className="h-8 flex-1 justify-start text-muted-foreground aria-expanded:not-hover:bg-transparent aria-expanded:not-hover:text-muted-foreground"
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
						className="size-8"
						aria-label="New project"
						onClick={create}
					>
						<Plus />
					</Button>
				</IconTooltip>
			</div>
			{!collapsed && <ProjectList />}
		</section>
	);
}
