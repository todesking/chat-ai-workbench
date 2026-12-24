import { PROJECT_NAME_MAX_LENGTH } from "@caw/shared";
import { useMutation } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { createProject } from "../../lib/mutations.ts";
import { NameDialog } from "./name-dialog.tsx";

// An open dialog creating a project, which is opened once created; render
// it only while it should be shown.
export function NewProjectDialog({
	onOpenChange,
}: {
	onOpenChange: (open: boolean) => void;
}) {
	const navigate = useNavigate();

	const create = useMutation({
		...createProject,
		// Errors are shown in the dialog.
		meta: { suppressErrorToast: true },
		onSuccess: (project) => {
			void navigate({ to: "/p/$projectId", params: { projectId: project.id } });
		},
	});

	return (
		<NameDialog
			title="New project"
			description="Group conversations with shared instructions and documents."
			maxLength={PROJECT_NAME_MAX_LENGTH}
			onCreate={(name) => create.mutateAsync(name)}
			onOpenChange={onOpenChange}
		/>
	);
}
