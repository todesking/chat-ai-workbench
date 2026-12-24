import { useQuery } from "@tanstack/react-query";
import { FolderClosed } from "lucide-react";
import { useState } from "react";
import { projectListQuery } from "../../api/queries.ts";
import {
	Command,
	CommandEmpty,
	CommandInput,
	CommandItem,
	CommandList,
} from "../../components/ui/command.tsx";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "../../components/ui/dialog.tsx";

// An open dialog choosing the project to move a conversation to (any but
// `currentProjectId`); render it only while it should be shown.
export function MoveToProjectDialog({
	title,
	currentProjectId,
	onMove,
	onOpenChange,
}: {
	// The conversation's title.
	title: string;
	currentProjectId: string | null;
	onMove: (projectId: string) => void;
	onOpenChange: (open: boolean) => void;
}) {
	const projects = useQuery(projectListQuery);
	const [search, setSearch] = useState("");
	const term = search.trim().toLocaleLowerCase();
	const choices = (projects.data ?? []).filter(
		(project) =>
			project.id !== currentProjectId &&
			project.name.toLocaleLowerCase().includes(term),
	);
	let empty = "No projects found.";
	if (projects.isPending) empty = "Loading...";
	else if (projects.isError) {
		empty = `Failed to load projects: ${projects.error.message}`;
	}

	return (
		<Dialog open onOpenChange={onOpenChange}>
			<DialogContent className="gap-2 p-2">
				<DialogHeader className="px-2 pt-2">
					<DialogTitle>Move to project</DialogTitle>
					<DialogDescription className="truncate">{title}</DialogDescription>
				</DialogHeader>
				<Command
					label="Search projects"
					shouldFilter={false}
					className="bg-transparent"
				>
					<CommandInput
						placeholder="Search projects"
						value={search}
						onValueChange={setSearch}
					/>
					{/* Ends in half a row, showing that more follow. */}
					<CommandList label="Projects" className="max-h-76">
						<CommandEmpty>{empty}</CommandEmpty>
						{choices.map((project) => (
							<CommandItem
								key={project.id}
								value={project.id}
								onSelect={() => onMove(project.id)}
							>
								<FolderClosed className="text-muted-foreground" />
								<span className="min-w-0 truncate">{project.name}</span>
							</CommandItem>
						))}
					</CommandList>
				</Command>
			</DialogContent>
		</Dialog>
	);
}
