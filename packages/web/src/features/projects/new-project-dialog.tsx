import { PROJECT_NAME_MAX_LENGTH } from "@caw/shared";
import { Link, useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { createProject } from "../../api/mutations.ts";
import { useAppMutation } from "../../api/use-app-mutation.ts";
import { NameDialog } from "../../components/common/name-dialog.tsx";
import { useMounted } from "../../lib/use-mounted.ts";

// An open dialog creating a project, which is opened once created, or only
// told about when the dialog has been closed meanwhile; render it only while
// it should be shown.
export function NewProjectDialog({
	onOpenChange,
}: {
	onOpenChange: (open: boolean) => void;
}) {
	const navigate = useNavigate();
	const mounted = useMounted();

	const create = useAppMutation({
		...createProject,
		// The dialog tells of errors.
		failureTitle: null,
		onSuccess: (project) => {
			if (mounted.current) {
				void navigate({
					to: "/p/$projectId",
					params: { projectId: project.id },
				});
				return;
			}
			toast(`Project "${project.name}" created`, {
				action: (
					<Link
						to="/p/$projectId"
						params={{ projectId: project.id }}
						className="text-xs font-medium text-primary underline-offset-4 hover:underline"
					>
						Open
					</Link>
				),
			});
		},
	});

	return (
		<NameDialog
			title="New project"
			description="Group conversations with shared instructions and documents."
			maxLength={PROJECT_NAME_MAX_LENGTH}
			failureTitle={(name) => `Could not create the project "${name}"`}
			onCreate={(name) => create.mutateAsync(name)}
			onOpenChange={onOpenChange}
		/>
	);
}
