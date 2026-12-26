import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { deleteProject } from "../../api/mutations.ts";
import { queryKeys } from "../../api/queries.ts";
import type { Project } from "../../api/types.ts";
import { ConfirmDialog } from "../../components/common/confirm-dialog.tsx";
import { countLabel } from "../../lib/format.ts";

// An open dialog moving a project to the trash once confirmed; render it only
// while it should be shown.
export function DeleteProjectDialog({
	project,
	shown,
	onOpenChange,
}: {
	project: Project;
	// Whether the page shows the project or something in it, and so is left for
	// the home page. Counts as of the confirmation.
	shown: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const remove = useMutation({
		...deleteProject,
		// Errors are shown in the dialog.
		meta: { suppressErrorToast: true },
		onMutate: () => ({ leave: shown }),
		onSuccess: async (_data, _id, { leave }) => {
			// First, as the page would fetch the project again. Unsaved changes to
			// its instructions or a document are not asked about: they can no
			// longer be saved.
			if (leave) await navigate({ to: "/", ignoreBlocker: true });
			queryClient.removeQueries({ queryKey: queryKeys.project(project.id) });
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
			onConfirm={() => remove.mutateAsync(project.id)}
			onOpenChange={onOpenChange}
		/>
	);
}
