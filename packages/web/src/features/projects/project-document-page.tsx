import { PROJECT_DOCUMENT_NAME_MAX_LENGTH } from "@caw/shared";
import { useQuery } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import { cn } from "cn";
import { ArrowLeft, ExternalLink } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";
import { blobUrl } from "../../api/blob-url.ts";
import type { ApiError } from "../../api/client.ts";
import { updateProjectDocument } from "../../api/mutations.ts";
import { projectDocumentQuery, projectQuery } from "../../api/queries.ts";
import type {
	ProjectDocumentDetail,
	ProjectDocumentPatch,
} from "../../api/types.ts";
import { useAppMutation } from "../../api/use-app-mutation.ts";
import { Field, TextField } from "../../components/common/field.tsx";
import {
	LoadError,
	RefetchNotice,
} from "../../components/common/load-error.tsx";
import { Page, Placeholder } from "../../components/common/page.tsx";
import { SaveButton } from "../../components/common/save-button.tsx";
import { SelectField } from "../../components/common/select-field.tsx";
import { TextLink } from "../../components/common/text-link.tsx";
import { useUnsavedChanges } from "../../components/common/unsaved-changes.tsx";
import { Button } from "../../components/ui/button.tsx";
import { Textarea } from "../../components/ui/textarea.tsx";
import { normalizeLineBreaks } from "../../lib/line-breaks.ts";
import {
	documentTypeLabel,
	documentTypeOptions,
	formatChars,
	hasNoText,
} from "../../lib/project-documents.ts";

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

// Only the edited fields; the others follow the fetched document.
type Draft = { name?: string; mediaType?: string; text?: string };

function DocumentEditor({
	document: loaded,
	refetchError,
}: {
	document: ProjectDocumentDetail;
	refetchError: ApiError | null;
}) {
	// Read from the cache here too: at the end of a save, this may be rendered
	// before the page is, and comparing the draft with the document before the
	// save could take later edits for saved ones.
	const { data: document = loaded } = useQuery({
		...projectDocumentQuery(loaded.projectId, loaded.id),
		enabled: false,
	});
	const formId = useId();
	const [draft, setDraft] = useState<Draft>({});
	const [submitted, setSubmitted] = useState(false);
	const saved = {
		name: document.name,
		mediaType: document.mediaType,
		text: normalizeLineBreaks(document.text),
	};
	const name = draft.name ?? saved.name;
	const mediaType = draft.mediaType ?? saved.mediaType;
	const text = draft.text ?? saved.text;
	const changes: Draft = {};
	if (draft.name !== undefined && draft.name.trim() !== document.name) {
		changes.name = draft.name.trim();
	}
	if (
		document.editable &&
		draft.mediaType !== undefined &&
		draft.mediaType !== saved.mediaType
	) {
		changes.mediaType = draft.mediaType;
	}
	if (
		document.editable &&
		draft.text !== undefined &&
		draft.text !== saved.text
	) {
		changes.text = draft.text;
	}
	const dirty = Object.keys(changes).length > 0;
	const nameMissing = name.trim() === "";

	const save = useAppMutation({
		...updateProjectDocument,
		failureTitle: ({
			savedName,
		}: {
			projectId: string;
			documentId: string;
			savedName: string;
			patch: ProjectDocumentPatch;
		}) => `Could not save the document "${savedName}"`,
		onSuccess: () => {
			toast.success("Saved");
		},
	});

	// While saving, an edit back to the document's value is one too, as that value
	// is about to change.
	const unsaved = dirty || (save.isPending && Object.keys(draft).length > 0);
	useUnsavedChanges({
		unsaved,
		saving: save.isPending,
		target: "this document",
	});

	const submit = () => {
		if (!dirty || save.isPending) return;
		setSubmitted(true);
		if (nameMissing) return;
		save.mutate(
			{
				projectId: document.projectId,
				documentId: document.id,
				savedName: document.name,
				patch: changes,
			},
			{
				// Edits made while saving stay unsaved.
				onSuccess: () => {
					setSubmitted(false);
					setDraft((current) => {
						const next = { ...current };
						if (next.name === draft.name) delete next.name;
						if (next.mediaType === draft.mediaType) delete next.mediaType;
						if (next.text === draft.text) delete next.text;
						return next;
					});
				},
			},
		);
	};

	// A field put back to the document's value follows the document again, except
	// while saving, when that value is about to change.
	const edit = (field: keyof Draft, value: string) => {
		setDraft((current) => {
			const next = { ...current, [field]: value };
			if (value === saved[field] && !save.isPending) delete next[field];
			return next;
		});
	};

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
					<SaveButton form={formId} saving={save.isPending} disabled={!dirty} />
				</div>
			}
		>
			<RefetchNotice name="document" error={refetchError} />
			<form
				id={formId}
				className="flex flex-col gap-4"
				onSubmit={(event) => {
					event.preventDefault();
					submit();
				}}
			>
				<TextField
					label="Name"
					error={submitted && nameMissing ? "Required" : undefined}
					maxLength={PROJECT_DOCUMENT_NAME_MAX_LENGTH}
					value={name}
					onChange={(value) => edit("name", value)}
				/>
				{document.editable && (
					<SelectField
						label="Type"
						options={documentTypeOptions([saved.mediaType, mediaType])}
						value={mediaType}
						onChange={(value) => edit("mediaType", value)}
					/>
				)}
				<p className="text-xs text-muted-foreground">
					{!document.editable && `${documentTypeLabel(document.mediaType)} · `}
					{formatChars(document.chars)}
					{unsaved && " · Unsaved changes"}
				</p>
				{document.editable ? (
					<Field label="Text">
						{(control) => (
							<Textarea
								{...control}
								spellCheck={false}
								className="min-h-96 font-mono text-sm md:text-sm"
								value={text}
								onChange={(event) => edit("text", event.target.value)}
							/>
						)}
					</Field>
				) : textless ? (
					<p className="text-sm text-warning">
						No text could be extracted from this PDF (it may be a scan), so
						conversations cannot read it.
					</p>
				) : (
					<Field
						label="Extracted text"
						hint="The text that conversations read. It cannot be edited."
					>
						{(control) => (
							<Textarea
								{...control}
								readOnly
								muted
								className="min-h-96 font-mono text-sm md:text-sm"
								value={document.text}
							/>
						)}
					</Field>
				)}
			</form>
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
			<Page title="Loading…">
				<Placeholder>Loading the document…</Placeholder>
			</Page>
		);
	}
	if (project.data !== undefined && project.data.deletedAt !== null) {
		return (
			<Page title={document.data?.name ?? "Document"}>
				<Placeholder>
					This document&apos;s project is in the trash, so the document cannot
					be edited.{" "}
					<TextLink className="font-medium">
						<Link to="/p/$projectId" params={{ projectId }}>
							Open {project.data.name}
						</Link>
					</TextLink>{" "}
					to restore it.
				</Placeholder>
			</Page>
		);
	}
	if (document.data === undefined) {
		return (
			<Page title="Document" description={<BackLink projectId={projectId} />}>
				{document.error.status === 404 ? (
					<Placeholder>This document does not exist.</Placeholder>
				) : (
					<LoadError
						message="Could not load the document"
						error={document.error}
					/>
				)}
			</Page>
		);
	}
	return (
		<DocumentEditor document={document.data} refetchError={document.error} />
	);
}
