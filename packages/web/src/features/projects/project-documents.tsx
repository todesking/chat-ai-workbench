import { PROJECT_DOCUMENT_NAME_MAX_LENGTH } from "@caw/shared";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { FilePlus, Trash2, Upload } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { toast } from "sonner";
import { errorMessage } from "../../api/client.ts";
import {
	createProjectDocument,
	deleteProjectDocument,
	uploadProjectDocument,
} from "../../api/mutations.ts";
import { projectDocumentsQuery } from "../../api/queries.ts";
import type { ProjectDocument } from "../../api/types.ts";
import { useAppMutation } from "../../api/use-app-mutation.ts";
import { ConfirmDialog } from "../../components/common/confirm-dialog.tsx";
import { LoadError } from "../../components/common/load-error.tsx";
import { NameDialog } from "../../components/common/name-dialog.tsx";
import { Placeholder } from "../../components/common/page.tsx";
import { TextLink } from "../../components/common/text-link.tsx";
import { Button } from "../../components/ui/button.tsx";
import { Input } from "../../components/ui/input.tsx";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "../../components/ui/table.tsx";
import { errorToast } from "../../lib/error-toast.ts";
import { formatDateTime } from "../../lib/format.ts";
import {
	documentTypeLabel,
	formatChars,
	hasNoText,
} from "../../lib/project-documents.ts";
import { useMounted } from "../../lib/use-mounted.ts";

// Sends the files one at a time; each failure is told with the file's name.
function UploadButton({ projectId }: { projectId: string }) {
	const { mutateAsync } = useAppMutation({
		...uploadProjectDocument,
		failureTitle: null,
	});
	const input = useRef<HTMLInputElement>(null);
	const [progress, setProgress] = useState<{
		current: number;
		total: number;
	} | null>(null);

	const upload = async (files: File[]) => {
		for (const [index, file] of files.entries()) {
			setProgress({ current: index + 1, total: files.length });
			try {
				await mutateAsync({ projectId, file });
			} catch (error) {
				errorToast(`Could not upload "${file.name}"`, errorMessage(error));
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
					: `Uploading ${progress.current} of ${progress.total}…`}
			</Button>
		</>
	);
}

// An open dialog creating an empty text document, which is opened once
// created, or only told about when the dialog has been closed meanwhile; render
// it only while it should be shown.
function NewDocumentDialog({
	projectId,
	onOpenChange,
}: {
	projectId: string;
	onOpenChange: (open: boolean) => void;
}) {
	const navigate = useNavigate();
	const mounted = useMounted();

	const create = useAppMutation({
		...createProjectDocument,
		// The dialog tells of errors.
		failureTitle: null,
		onSuccess: (document) => {
			if (mounted.current) {
				void navigate({
					to: "/p/$projectId/documents/$documentId",
					params: { projectId, documentId: document.id },
				});
				return;
			}
			toast(`Document "${document.name}" created`, {
				action: (
					<TextLink className="text-xs font-medium">
						<Link
							to="/p/$projectId/documents/$documentId"
							params={{ projectId, documentId: document.id }}
						>
							Open
						</Link>
					</TextLink>
				),
			});
		},
	});

	return (
		<NameDialog
			title="New text document"
			description="Create an empty document and open it for editing. A name ending in .md makes it Markdown, any other name Text."
			target="the new document"
			maxLength={PROJECT_DOCUMENT_NAME_MAX_LENGTH}
			failureTitle={(name) => `Could not create the document "${name}"`}
			onCreate={(name) => create.mutateAsync({ projectId, name })}
			onOpenChange={onOpenChange}
		/>
	);
}

function DeleteDocumentDialog({
	document,
	onOpenChange,
}: {
	document: ProjectDocument;
	onOpenChange: (open: boolean) => void;
}) {
	const remove = useAppMutation({
		...deleteProjectDocument,
		// The dialog tells of errors.
		failureTitle: null,
		onSuccess: () => {
			toast(`Document "${document.name}" deleted`);
		},
	});
	return (
		<ConfirmDialog
			title={`Delete "${document.name}"?`}
			description="The document is deleted for good. Conversations in the project can no longer read it."
			confirmLabel="Delete document"
			failureTitle={`Could not delete the document "${document.name}"`}
			onConfirm={() =>
				remove.mutateAsync({
					projectId: document.projectId,
					documentId: document.id,
				})
			}
			onOpenChange={onOpenChange}
		/>
	);
}

function DocumentTable({
	documents,
	onDelete,
}: {
	documents: ProjectDocument[];
	onDelete: (document: ProjectDocument) => void;
}) {
	return (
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
							<TextLink className="font-medium">
								<Link
									to="/p/$projectId/documents/$documentId"
									params={{
										projectId: document.projectId,
										documentId: document.id,
									}}
								>
									{document.name}
								</Link>
							</TextLink>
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
								onClick={() => onDelete(document)}
							>
								<Trash2 />
							</Button>
						</TableCell>
					</TableRow>
				))}
			</TableBody>
		</Table>
	);
}

// The Documents tab of the project page.
export function ProjectDocuments({ projectId }: { projectId: string }) {
	const documents = useQuery(projectDocumentsQuery(projectId));
	const [creating, setCreating] = useState(false);
	// Kept here so that its dialog stays whatever the list shows.
	const [deleting, setDeleting] = useState<ProjectDocument | null>(null);
	let content: ReactNode;
	if (documents.isPending) {
		content = <Placeholder>Loading…</Placeholder>;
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
		content = (
			<>
				<DocumentTable documents={documents.data} onDelete={setDeleting} />
				{documents.data.some(hasNoText) && (
					<p className="text-xs text-muted-foreground">
						No text could be extracted from the PDFs marked "No text extracted"
						(such as scans), so conversations cannot read them.
					</p>
				)}
			</>
		);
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
			{deleting !== null && (
				<DeleteDocumentDialog
					document={deleting}
					onOpenChange={(open) => {
						if (!open) setDeleting(null);
					}}
				/>
			)}
		</div>
	);
}
