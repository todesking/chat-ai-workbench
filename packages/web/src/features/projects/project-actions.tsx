import { PROJECT_NAME_MAX_LENGTH } from "@caw/shared";
import { useQuery } from "@tanstack/react-query";
import {
	createContext,
	type ReactNode,
	useContext,
	useMemo,
	useState,
} from "react";
import { updateProject } from "../../api/mutations.ts";
import { projectListQuery } from "../../api/queries.ts";
import type { Project } from "../../api/types.ts";
import { useAppMutation } from "../../api/use-app-mutation.ts";
import { RenameDialog } from "../../components/common/rename-dialog.tsx";
import { DeleteProjectDialog } from "./delete-project-dialog.tsx";
import { NewProjectDialog } from "./new-project-dialog.tsx";

type ProjectActions = {
	create: () => void;
	rename: (project: Project) => void;
	remove: (project: Project) => void;
};

const ProjectActionsContext = createContext<ProjectActions | null>(null);

export function useProjectActions(): ProjectActions {
	const actions = useContext(ProjectActionsContext);
	if (actions === null) throw new Error("No ProjectActionsProvider");
	return actions;
}

// Shows the project as it is now: its conversations may change meanwhile.
function DeleteListedProjectDialog({
	project,
	onOpenChange,
}: {
	project: Project;
	onOpenChange: (open: boolean) => void;
}) {
	const projects = useQuery(projectListQuery);
	return (
		<DeleteProjectDialog
			project={projects.data?.find((p) => p.id === project.id) ?? project}
			onOpenChange={onOpenChange}
		/>
	);
}

// The dialogs that the sidebar's projects open. In the layout, so that they stay
// when the project, the list or the sidebar around it goes away.
export function ProjectActionsProvider({ children }: { children: ReactNode }) {
	const rename = useAppMutation({
		...updateProject,
		// The dialog tells of errors.
		failureTitle: null,
	});
	const [creating, setCreating] = useState(false);
	const [renaming, setRenaming] = useState<Project | null>(null);
	const [deleting, setDeleting] = useState<Project | null>(null);
	const actions = useMemo(
		(): ProjectActions => ({
			create: () => setCreating(true),
			rename: setRenaming,
			remove: setDeleting,
		}),
		[],
	);
	return (
		<ProjectActionsContext value={actions}>
			{children}
			{creating && <NewProjectDialog onOpenChange={setCreating} />}
			{renaming !== null && (
				<RenameDialog
					title="Rename project"
					description="Set the name of this project."
					label="Name"
					target="the project name"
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
				<DeleteListedProjectDialog
					project={deleting}
					onOpenChange={(open) => {
						if (!open) setDeleting(null);
					}}
				/>
			)}
		</ProjectActionsContext>
	);
}
