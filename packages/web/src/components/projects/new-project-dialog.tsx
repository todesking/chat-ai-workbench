import { PROJECT_NAME_MAX_LENGTH } from "@caw/core/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useId, useState } from "react";
import { apiCall, client } from "../../lib/api.ts";
import { queryKeys } from "../../lib/queries.ts";
import { Field, invalidProps } from "../settings/field.tsx";
import { Button } from "../ui/button.tsx";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "../ui/dialog.tsx";
import { Input } from "../ui/input.tsx";

// An open dialog creating a project, which is opened once created; render
// it only while it should be shown.
export function NewProjectDialog({
	onOpenChange,
}: {
	onOpenChange: (open: boolean) => void;
}) {
	const nameId = useId();
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const [name, setName] = useState("");
	const [submitted, setSubmitted] = useState(false);
	const create = useMutation({
		mutationFn: (name: string) =>
			apiCall(client.api.projects.$post({ json: { name } })),
		meta: { suppressErrorToast: true },
		onSuccess: (project) => {
			queryClient.setQueryData(queryKeys.project(project.id), project);
			void queryClient.invalidateQueries({ queryKey: queryKeys.projectList });
			onOpenChange(false);
			void navigate({
				to: "/p/$projectId",
				params: { projectId: project.id },
			});
		},
	});
	const nameError = submitted && name.trim() === "" ? "Required" : undefined;

	return (
		<Dialog open onOpenChange={onOpenChange}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>New project</DialogTitle>
					<DialogDescription>
						Group conversations with shared instructions and documents.
					</DialogDescription>
				</DialogHeader>
				<form
					className="flex flex-col gap-4"
					onSubmit={(event) => {
						event.preventDefault();
						setSubmitted(true);
						if (name.trim() === "") return;
						create.mutate(name.trim());
					}}
				>
					<Field id={nameId} label="Name" error={nameError}>
						<Input
							id={nameId}
							autoComplete="off"
							autoFocus
							maxLength={PROJECT_NAME_MAX_LENGTH}
							value={name}
							onChange={(event) => setName(event.target.value)}
							{...invalidProps(nameId, nameError)}
						/>
					</Field>
					{create.isError && (
						<p role="alert" className="text-xs text-destructive">
							{create.error.message}
						</p>
					)}
					<DialogFooter>
						<Button
							type="button"
							variant="outline"
							onClick={() => onOpenChange(false)}
						>
							Cancel
						</Button>
						<Button type="submit" disabled={create.isPending}>
							Create
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}
