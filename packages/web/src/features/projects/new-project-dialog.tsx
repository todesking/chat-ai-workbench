import { PROJECT_NAME_MAX_LENGTH } from "@caw/shared";
import { Link, useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { createProject } from "../../api/mutations.ts";
import { useAppMutation } from "../../api/use-app-mutation.ts";
import { NameDialog } from "../../components/common/name-dialog.tsx";
import { TextLink } from "../../components/common/text-link.tsx";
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
					<TextLink className="text-xs font-medium">
						<Link to="/p/$projectId" params={{ projectId: project.id }}>
							Open
						</Link>
					</TextLink>
				),
			});
		},
	});

	return (
		<NameDialog
			title="New project"
			description="Group conversations with shared instructions and documents."
			target="the new project"
			maxLength={PROJECT_NAME_MAX_LENGTH}
			failureTitle={(name) => `Could not create the project "${name}"`}
			onCreate={(name) => create.mutateAsync(name)}
			onOpenChange={onOpenChange}
		/>
	);
}
