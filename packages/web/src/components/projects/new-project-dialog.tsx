import { PROJECT_NAME_MAX_LENGTH } from "@caw/shared";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { apiCall, client } from "../../lib/api.ts";
import { queryKeys } from "../../lib/queries.ts";
import { NameDialog } from "./name-dialog.tsx";

// An open dialog creating a project, which is opened once created; render
// it only while it should be shown.
export function NewProjectDialog({
	onOpenChange,
}: {
	onOpenChange: (open: boolean) => void;
}) {
	const queryClient = useQueryClient();
	const navigate = useNavigate();

	const create = async (name: string) => {
		const project = await apiCall(
			client.api.projects.$post({ json: { name } }),
		);
		queryClient.setQueryData(queryKeys.project(project.id), project);
		void queryClient.invalidateQueries({ queryKey: queryKeys.projectList });
		void navigate({ to: "/p/$projectId", params: { projectId: project.id } });
	};

	return (
		<NameDialog
			title="New project"
			description="Group conversations with shared instructions and documents."
			maxLength={PROJECT_NAME_MAX_LENGTH}
			onCreate={create}
			onOpenChange={onOpenChange}
		/>
	);
}
