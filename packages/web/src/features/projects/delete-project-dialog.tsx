import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { deleteProject } from "../../api/mutations.ts";
import { queryKeys } from "../../api/queries.ts";
import type { Project } from "../../api/types.ts";
import { useAppMutation } from "../../api/use-app-mutation.ts";
import { ConfirmDialog } from "../../components/common/confirm-dialog.tsx";
import { countLabel } from "../../lib/format.ts";
import { useGetOpenProjectId } from "./open-project.ts";

// An open dialog moving a project to the trash once confirmed; render it only
// while it should be shown.
export function DeleteProjectDialog({
	project,
	onOpenChange,
}: {
	project: Project;
	onOpenChange: (open: boolean) => void;
}) {
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const getOpenProjectId = useGetOpenProjectId();
	const remove = useAppMutation({
		...deleteProject,
		// The dialog tells of errors.
		failureTitle: null,
		onMutate: () => ({ shown: getOpenProjectId() === project.id }),
		onSuccess: async (_data, _id, { shown }) => {
			// The dialog may have been closed and another page opened meanwhile.
			if (shown && getOpenProjectId() === project.id) {
				// Unsaved changes to its instructions or a document are not asked
				// about: they can no longer be saved.
				await navigate({ to: "/", ignoreBlocker: true });
				// Only now, as the page would fetch the project again. A page that
				// stays needs the query, to show that the project is in the trash.
				queryClient.removeQueries({ queryKey: queryKeys.project(project.id) });
			}
			toast(`Project "${project.name}" moved to the trash`);
		},
	});
	return (
		<ConfirmDialog
			title={`Delete "${project.name}"?`}
			description={
				<>
					The project is moved to the trash with its documents and{" "}
					{countLabel(project.conversationCount, "conversation")}. You can
					restore it from the trash.
				</>
			}
			confirmLabel="Delete project"
			failureTitle={`Could not delete the project "${project.name}"`}
			onConfirm={() => remove.mutateAsync(project.id)}
			onOpenChange={onOpenChange}
		/>
	);
}
