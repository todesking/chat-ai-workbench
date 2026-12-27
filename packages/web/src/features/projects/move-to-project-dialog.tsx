import { useQuery } from "@tanstack/react-query";
import { FolderClosed } from "lucide-react";
import { useState } from "react";
import { projectListQuery } from "../../api/queries.ts";
import { useSubmit } from "../../components/common/use-submit.ts";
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
import { useMounted } from "../../lib/use-mounted.ts";

// An open dialog choosing the project to move a conversation to (any but
// `currentProjectId`); render it only while it should be shown. It closes once
// `onMove` resolves, and shows its error.
export function MoveToProjectDialog({
	title,
	currentProjectId,
	onMove,
	onOpenChange,
}: {
	// The conversation's title.
	title: string;
	currentProjectId: string | null;
	onMove: (projectId: string) => Promise<unknown>;
	onOpenChange: (open: boolean) => void;
}) {
	const projects = useQuery(projectListQuery);
	const [search, setSearch] = useState("");
	const mounted = useMounted();
	const { submit, pending, error } = useSubmit(async (projectId: string) => {
		await onMove(projectId);
		// Once closed, it would close the one opened after it.
		if (mounted.current) onOpenChange(false);
	});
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
				{error !== null && (
					<p role="alert" className="px-2 text-xs text-destructive">
						{error}
					</p>
				)}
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
								disabled={pending}
								onSelect={() => void submit(project.id)}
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
