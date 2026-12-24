import { PROJECT_DOCUMENT_NAME_MAX_LENGTH } from "@caw/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { FilePlus, Trash2, Upload } from "lucide-react";
import { type ReactNode, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { apiCall, client, errorMessage } from "../../lib/api.ts";
import type { ProjectDocument } from "../../lib/api-types.ts";
import { formatDateTime } from "../../lib/format.ts";
import {
	documentTypeLabel,
	formatChars,
	hasNoText,
} from "../../lib/project-documents.ts";
import { projectDocumentsQuery, queryKeys } from "../../lib/queries.ts";
import { ConfirmDialog } from "../common/confirm-dialog.tsx";
import { Field, invalidProps } from "../common/field.tsx";
import { LoadError } from "../common/load-error.tsx";
import { Placeholder } from "../common/page.tsx";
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
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "../ui/table.tsx";

// The document list, the project (its document count) and the project list.
function invalidateDocuments(
	queryClient: ReturnType<typeof useQueryClient>,
	projectId: string,
) {
	void queryClient.invalidateQueries({
		queryKey: queryKeys.projectDocuments(projectId),
		exact: true,
	});
	void queryClient.invalidateQueries({
		queryKey: queryKeys.project(projectId),
		exact: true,
	});
	void queryClient.invalidateQueries({ queryKey: queryKeys.projectList });
}

// Sends the files one at a time; each failure is told with the file's name.
function UploadButton({ projectId }: { projectId: string }) {
	const queryClient = useQueryClient();
	const input = useRef<HTMLInputElement>(null);
	const [progress, setProgress] = useState<{
		current: number;
		total: number;
	} | null>(null);

	const upload = async (files: File[]) => {
		for (const [index, file] of files.entries()) {
			setProgress({ current: index + 1, total: files.length });
			try {
				await apiCall(
					client.api.projects[":id"].documents.upload.$post({
						param: { id: projectId },
						form: { file },
					}),
				);
				invalidateDocuments(queryClient, projectId);
			} catch (error) {
				toast.error(`Could not upload "${file.name}"`, {
					description: errorMessage(error),
				});
			}
		}
		setProgress(null);
	};

	return (
		<>
			<Input
				ref={input}
				type="file"
				multiple
				accept="text/*,.md,.markdown,.txt,.json,.csv,application/json,application/pdf,.pdf"
				aria-label="Files to upload"
				className="hidden"
				onChange={(event) => {
					const files = [...(event.target.files ?? [])];
					// Lets the same file be chosen again.
					event.target.value = "";
					if (files.length > 0) void upload(files);
				}}
			/>
			<Button
				type="button"
				variant="outline"
				size="sm"
				disabled={progress !== null}
				onClick={() => input.current?.click()}
			>
				<Upload />
				{progress === null
					? "Upload"
					: `Uploading ${progress.current} of ${progress.total}...`}
			</Button>
		</>
	);
}

// An open dialog creating an empty text document, which is opened once
// created; render it only while it should be shown.
function NewDocumentDialog({
	projectId,
	onOpenChange,
}: {
	projectId: string;
	onOpenChange: (open: boolean) => void;
}) {
	const nameId = useId();
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const [name, setName] = useState("");
	const [submitted, setSubmitted] = useState(false);
	const create = useMutation({
		mutationFn: (name: string) =>
			apiCall(
				client.api.projects[":id"].documents.$post({
					param: { id: projectId },
					json: { name, text: "" },
				}),
			),
		meta: { suppressErrorToast: true },
		onSuccess: (document) => {
			queryClient.setQueryData(
				queryKeys.projectDocument(projectId, document.id),
				{ ...document, text: "" },
			);
			invalidateDocuments(queryClient, projectId);
			onOpenChange(false);
			void navigate({
				to: "/p/$projectId/documents/$documentId",
				params: { projectId, documentId: document.id },
			});
		},
	});
	const nameError = submitted && name.trim() === "" ? "Required" : undefined;

	return (
		<Dialog open onOpenChange={onOpenChange}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>New text document</DialogTitle>
					<DialogDescription>
						Create an empty Markdown document and open it for editing.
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
							maxLength={PROJECT_DOCUMENT_NAME_MAX_LENGTH}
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

function DeleteDocumentDialog({
	document,
	onOpenChange,
}: {
	document: ProjectDocument;
	onOpenChange: (open: boolean) => void;
}) {
	const queryClient = useQueryClient();
	const remove = useMutation({
		mutationFn: () =>
			apiCall(
				client.api.projects[":id"].documents[":documentId"].$delete({
					param: { id: document.projectId, documentId: document.id },
				}),
			),
		// Errors are shown in the dialog.
		meta: { suppressErrorToast: true },
		onSuccess: () => {
			queryClient.removeQueries({
				queryKey: queryKeys.projectDocument(document.projectId, document.id),
			});
			invalidateDocuments(queryClient, document.projectId);
			toast(`Document "${document.name}" deleted`);
		},
	});
	return (
		<ConfirmDialog
			title={`Delete "${document.name}"?`}
			description="The document is deleted for good. Conversations in the project can no longer read it."
			confirmLabel="Delete document"
			onConfirm={() => remove.mutateAsync()}
			onOpenChange={onOpenChange}
		/>
	);
}

function DocumentTable({ documents }: { documents: ProjectDocument[] }) {
	const [deleting, setDeleting] = useState<ProjectDocument | null>(null);
	return (
		<>
			<Table aria-label="Documents">
				<TableHeader>
					<TableRow>
						<TableHead>Name</TableHead>
						<TableHead>Type</TableHead>
						<TableHead>Length</TableHead>
						<TableHead>Updated</TableHead>
						<TableHead>
							<span className="sr-only">Actions</span>
						</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{documents.map((document) => (
						<TableRow key={document.id}>
							<TableCell className="max-w-64 truncate">
								<Link
									to="/p/$projectId/documents/$documentId"
									params={{
										projectId: document.projectId,
										documentId: document.id,
									}}
									className="font-medium text-primary underline-offset-4 hover:underline"
								>
									{document.name}
								</Link>
							</TableCell>
							<TableCell>{documentTypeLabel(document.mediaType)}</TableCell>
							<TableCell>
								{hasNoText(document) ? (
									<span className="text-warning">No text extracted</span>
								) : (
									formatChars(document.chars)
								)}
							</TableCell>
							<TableCell className="text-muted-foreground">
								{formatDateTime(document.updatedAt)}
							</TableCell>
							<TableCell className="text-right">
								<Button
									type="button"
									variant="ghost"
									size="icon-sm"
									aria-label={`Delete "${document.name}"`}
									onClick={() => setDeleting(document)}
								>
									<Trash2 />
								</Button>
							</TableCell>
						</TableRow>
					))}
				</TableBody>
			</Table>
			{deleting !== null && (
				<DeleteDocumentDialog
					document={deleting}
					onOpenChange={(open) => {
						if (!open) setDeleting(null);
					}}
				/>
			)}
		</>
	);
}

// The Documents tab of the project page.
export function ProjectDocuments({ projectId }: { projectId: string }) {
	const documents = useQuery(projectDocumentsQuery(projectId));
	const [creating, setCreating] = useState(false);
	let content: ReactNode;
	if (documents.isPending) {
		content = <Placeholder>Loading...</Placeholder>;
	} else if (documents.data === undefined) {
		content = null;
	} else if (documents.data.length === 0) {
		content = (
			<Placeholder>
				No documents yet. Conversations in the project can search and read the
				documents added here.
			</Placeholder>
		);
	} else {
		content = <DocumentTable documents={documents.data} />;
		if (documents.data.some(hasNoText)) {
			content = (
				<>
					{content}
					<p className="text-xs text-muted-foreground">
						No text could be extracted from the PDFs marked "No text extracted"
						(such as scans), so conversations cannot read them.
					</p>
				</>
			);
		}
	}
	return (
		<div className="flex flex-col gap-3">
			<div className="flex flex-wrap items-center gap-2">
				<UploadButton projectId={projectId} />
				<Button
					type="button"
					variant="outline"
					size="sm"
					onClick={() => setCreating(true)}
				>
					<FilePlus />
					New text document
				</Button>
			</div>
			<LoadError
				message="Could not load the documents"
				error={documents.error}
			/>
			{content}
			{creating && (
				<NewDocumentDialog projectId={projectId} onOpenChange={setCreating} />
			)}
		</div>
	);
}
