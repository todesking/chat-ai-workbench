import { PROJECT_DOCUMENT_NAME_MAX_LENGTH } from "@caw/core/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getRouteApi, Link, useBlocker } from "@tanstack/react-router";
import { cn } from "cn";
import { ArrowLeft, ExternalLink } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";
import { RefetchNotice } from "../components/common/load-error.tsx";
import { Page, Placeholder } from "../components/common/page.tsx";
import { Field, invalidProps } from "../components/settings/field.tsx";
import { Button } from "../components/ui/button.tsx";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "../components/ui/dialog.tsx";
import { Input } from "../components/ui/input.tsx";
import { Textarea } from "../components/ui/textarea.tsx";
import { type ApiError, apiCall, client } from "../lib/api.ts";
import type { ProjectDocumentDetail } from "../lib/api-types.ts";
import {
	documentTypeLabel,
	formatChars,
	hasNoText,
} from "../lib/project-documents.ts";
import {
	projectDocumentQuery,
	projectQuery,
	queryKeys,
} from "../lib/queries.ts";
import { blobUrl } from "../lib/tool-parts.ts";

const route = getRouteApi("/p/$projectId/documents/$documentId");

export function ProjectDocumentRoute() {
	const { projectId, documentId } = route.useParams();
	return (
		<ProjectDocumentPage
			key={`${projectId}/${documentId}`}
			projectId={projectId}
			documentId={documentId}
		/>
	);
}

function BackLink({ projectId }: { projectId: string }) {
	const project = useQuery(projectQuery(projectId));
	return (
		<Link
			to="/p/$projectId"
			params={{ projectId }}
			search={{ tab: "documents" }}
			className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
		>
			<ArrowLeft className="size-4 shrink-0" />
			{project.data === undefined
				? "Back to the project"
				: `Back to ${project.data.name}`}
		</Link>
	);
}

// Asks before leaving with unsaved changes; render it only while blocked.
function UnsavedChangesDialog({
	onStay,
	onDiscard,
}: {
	onStay: () => void;
	onDiscard: () => void;
}) {
	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open) onStay();
			}}
		>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>Discard unsaved changes?</DialogTitle>
					<DialogDescription>
						Your changes to this document have not been saved.
					</DialogDescription>
				</DialogHeader>
				<DialogFooter>
					<Button type="button" variant="outline" onClick={onStay}>
						Keep editing
					</Button>
					<Button type="button" variant="destructive" onClick={onDiscard}>
						Discard changes
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

// Only the edited fields; the others follow the fetched document.
type Draft = { name?: string; text?: string };

function DocumentEditor({
	document,
	refetchError,
}: {
	document: ProjectDocumentDetail;
	refetchError: ApiError | null;
}) {
	const formId = useId();
	const nameId = useId();
	const textId = useId();
	const queryClient = useQueryClient();
	const [draft, setDraft] = useState<Draft>({});
	const name = draft.name ?? document.name;
	const text = draft.text ?? document.text;
	const changes: Draft = {};
	if (draft.name !== undefined && draft.name.trim() !== document.name) {
		changes.name = draft.name.trim();
	}
	if (
		document.editable &&
		draft.text !== undefined &&
		draft.text !== document.text
	) {
		changes.text = draft.text;
	}
	const dirty = Object.keys(changes).length > 0;
	const nameError = name.trim() === "" ? "Required" : undefined;

	const save = useMutation({
		mutationFn: ({ changes }: { draft: Draft; changes: Draft }) =>
			apiCall(
				client.api.projects[":id"].documents[":documentId"].$patch({
					param: { id: document.projectId, documentId: document.id },
					json: changes,
				}),
			),
		onSuccess: (updated, sent) => {
			queryClient.setQueryData<ProjectDocumentDetail>(
				queryKeys.projectDocument(document.projectId, document.id),
				(current) =>
					current && { ...updated, text: sent.changes.text ?? current.text },
			);
			void queryClient.invalidateQueries({
				queryKey: queryKeys.projectDocuments(document.projectId),
				exact: true,
			});
			// Edits made while saving stay unsaved.
			setDraft((current) => {
				const next = { ...current };
				if (next.name === sent.draft.name) delete next.name;
				if (next.text === sent.draft.text) delete next.text;
				return next;
			});
			toast.success("Saved");
		},
	});

	// A field put back to the document's value follows the document again, except
	// while saving, when that value is about to change.
	const edit = (field: keyof Draft, value: string) => {
		setDraft((current) => {
			const next = { ...current, [field]: value };
			if (value === document[field] && !save.isPending) delete next[field];
			return next;
		});
	};

	const blocker = useBlocker({
		shouldBlockFn: () => dirty,
		enableBeforeUnload: () => dirty,
		withResolver: true,
	});

	const textless = hasNoText(document);
	return (
		<Page
			title={document.name}
			description={<BackLink projectId={document.projectId} />}
			actions={
				<div
					className={cn(
						"flex shrink-0 items-center gap-2",
						!document.editable && "basis-full @lg:basis-auto",
					)}
				>
					{!document.editable && (
						<Button asChild variant="outline" size="sm">
							<a
								href={blobUrl(document.fileHash)}
								target="_blank"
								rel="noreferrer"
							>
								<ExternalLink />
								Open original file
							</a>
						</Button>
					)}
					<Button
						type="submit"
						form={formId}
						size="sm"
						disabled={!dirty || nameError !== undefined || save.isPending}
					>
						{/* As wide as "Saving..." all the time, so that saving does not
						    wrap the title anew. */}
						<span className="grid">
							<span aria-hidden className="invisible col-start-1 row-start-1">
								Saving...
							</span>
							<span className="col-start-1 row-start-1">
								{save.isPending ? "Saving..." : "Save"}
							</span>
						</span>
					</Button>
				</div>
			}
		>
			<RefetchNotice name="document" error={refetchError} />
			<form
				id={formId}
				className="flex flex-col gap-4"
				onSubmit={(event) => {
					event.preventDefault();
					if (!dirty || nameError !== undefined || save.isPending) return;
					save.mutate({ draft, changes });
				}}
			>
				<Field id={nameId} label="Name" error={nameError}>
					<Input
						id={nameId}
						autoComplete="off"
						maxLength={PROJECT_DOCUMENT_NAME_MAX_LENGTH}
						value={name}
						onChange={(event) => edit("name", event.target.value)}
						{...invalidProps(nameId, nameError)}
					/>
				</Field>
				<p className="text-xs text-muted-foreground">
					{documentTypeLabel(document.mediaType)} ·{" "}
					{formatChars(document.chars)}
					{dirty && " · Unsaved changes"}
				</p>
				{document.editable ? (
					<Field id={textId} label="Text" error={undefined}>
						<Textarea
							id={textId}
							spellCheck={false}
							className="min-h-96 font-mono text-sm md:text-sm"
							value={text}
							onChange={(event) => edit("text", event.target.value)}
						/>
					</Field>
				) : textless ? (
					<p className="text-sm text-warning">
						No text could be extracted from this PDF (it may be a scan), so
						conversations cannot read it.
					</p>
				) : (
					<Field
						id={textId}
						label="Extracted text"
						error={undefined}
						hint="The text that conversations read. It cannot be edited."
					>
						<Textarea
							id={textId}
							readOnly
							muted
							className="min-h-96 font-mono text-sm md:text-sm"
							value={document.text}
						/>
					</Field>
				)}
			</form>
			{blocker.status === "blocked" && (
				<UnsavedChangesDialog
					onStay={blocker.reset}
					onDiscard={blocker.proceed}
				/>
			)}
		</Page>
	);
}

export function ProjectDocumentPage({
	projectId,
	documentId,
}: {
	projectId: string;
	documentId: string;
}) {
	const document = useQuery(projectDocumentQuery(projectId, documentId));
	const project = useQuery(projectQuery(projectId));
	// A project that failed to load is pending again while fetched again, which
	// must not unmount the editor.
	if (document.isPending || !project.isFetched) {
		return (
			<Page title="Loading...">
				<Placeholder>Loading the document...</Placeholder>
			</Page>
		);
	}
	if (project.data !== undefined && project.data.deletedAt !== null) {
		return (
			<Page title={document.data?.name ?? "Document"}>
				<Placeholder>
					This document&apos;s project is in the trash, so the document cannot
					be edited.{" "}
					<Link
						to="/p/$projectId"
						params={{ projectId }}
						className="font-medium text-primary underline-offset-4 hover:underline"
					>
						Open {project.data.name}
					</Link>{" "}
					to restore it.
				</Placeholder>
			</Page>
		);
	}
	if (document.data === undefined) {
		return (
			<Page title="Document" description={<BackLink projectId={projectId} />}>
				<Placeholder>
					{document.error.status === 404
						? "This document does not exist."
						: `Failed to load the document: ${document.error.message}`}
				</Placeholder>
			</Page>
		);
	}
	return (
		<DocumentEditor document={document.data} refetchError={document.error} />
	);
}
