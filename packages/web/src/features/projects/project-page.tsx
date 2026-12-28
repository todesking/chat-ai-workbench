import { useQuery } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import { ArchiveRestore, Ellipsis, FolderClosed, Settings } from "lucide-react";
import { type Dispatch, type SetStateAction, useEffect, useState } from "react";
import { toast } from "sonner";
import type { ApiError } from "../../api/client.ts";
import { restoreProject } from "../../api/mutations.ts";
import { projectConversationsQuery, projectQuery } from "../../api/queries.ts";
import type { Project } from "../../api/types.ts";
import { useAppMutation } from "../../api/use-app-mutation.ts";
import { IconTooltip } from "../../components/common/icon-tooltip.tsx";
import {
	LoadError,
	RefetchNotice,
} from "../../components/common/load-error.tsx";
import { LoadMoreButton } from "../../components/common/load-more-button.tsx";
import { Page, Placeholder } from "../../components/common/page.tsx";
import { TextLink } from "../../components/common/text-link.tsx";
import { Button } from "../../components/ui/button.tsx";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu.tsx";
import {
	Tabs,
	TabsContent,
	TabsList,
	TabsTrigger,
} from "../../components/ui/tabs.tsx";
import { UNTITLED } from "../../lib/conversation-title.ts";
import { countLabel, formatDateTime } from "../../lib/format.ts";
import { useKeptError } from "../../lib/use-kept-error.ts";
import { usePagedQuery } from "../../lib/use-paged-query.ts";
import { projectDraftKey } from "../chat/composer/composer-draft.ts";
import { NewChatComposer } from "../chat/composer/new-chat-composer.tsx";
import { DeleteProjectDialog } from "./delete-project-dialog.tsx";
import { ProjectDocuments } from "./project-documents.tsx";
import { validateProjectSearch } from "./project-search.ts";
import { ProjectSettingsDialog } from "./project-settings-dialog.tsx";
import {
	type InstructionsDraft,
	ProjectSystemPrompt,
} from "./project-system-prompt.tsx";

const route = getRouteApi("/p/$projectId");

export function ProjectRoute() {
	const { projectId } = route.useParams();
	return <ProjectPage key={projectId} projectId={projectId} />;
}

function ProjectConversations({ projectId }: { projectId: string }) {
	const list = usePagedQuery(projectConversationsQuery(projectId));
	const { items } = list;
	if (list.isPending) return <Placeholder>Loading…</Placeholder>;
	const loadError = (
		<LoadError message="Could not load the conversations" error={list.error} />
	);
	if (items === undefined) return loadError;
	if (items.length === 0 && !list.hasNextPage) {
		return (
			<>
				<Placeholder>No conversations in this project yet.</Placeholder>
				{loadError}
			</>
		);
	}
	return (
		<div className="flex flex-col gap-2">
			<ul aria-label="Project conversations" className="flex flex-col gap-1">
				{items.map((conversation) => {
					const title = conversation.title ?? UNTITLED;
					return (
						<li key={conversation.id}>
							<Link
								to="/c/$conversationId"
								params={{ conversationId: conversation.id }}
								className="flex items-center justify-between gap-4 rounded-md px-3 py-2 hover:bg-muted"
							>
								<span className="min-w-0 truncate font-medium">{title}</span>
								<span className="shrink-0 text-xs text-muted-foreground">
									{formatDateTime(conversation.updatedAt)}
								</span>
							</Link>
						</li>
					);
				})}
			</ul>
			{loadError}
			<LoadMoreButton
				list={list}
				variant="ghost"
				size="sm"
				className="self-center"
			/>
		</div>
	);
}

function ProjectActions({ project }: { project: Project }) {
	const [editing, setEditing] = useState(false);
	const [deleting, setDeleting] = useState(false);
	return (
		<div className="flex shrink-0 items-center gap-1">
			<IconTooltip label="Settings">
				<Button
					variant="ghost"
					size="icon-sm"
					aria-label="Settings"
					onClick={() => setEditing(true)}
				>
					<Settings />
				</Button>
			</IconTooltip>
			<DropdownMenu>
				<IconTooltip label="Project actions">
					<DropdownMenuTrigger asChild>
						<Button variant="ghost" size="icon-sm" aria-label="Project actions">
							<Ellipsis />
						</Button>
					</DropdownMenuTrigger>
				</IconTooltip>
				<DropdownMenuContent align="end">
					<DropdownMenuItem
						variant="destructive"
						onSelect={() => setDeleting(true)}
					>
						Delete…
					</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>
			{editing && (
				<ProjectSettingsDialog project={project} onOpenChange={setEditing} />
			)}
			{deleting && (
				<DeleteProjectDialog project={project} onOpenChange={setDeleting} />
			)}
		</div>
	);
}

const PROJECT_ICON = (
	<FolderClosed aria-hidden className="size-4 text-muted-foreground" />
);

// A project in the trash can only be restored.
function TrashedProjectView({
	project,
	refetchError,
}: {
	project: Project;
	refetchError: ApiError | null;
}) {
	const restore = useAppMutation({
		...restoreProject,
		failureTitle: ({ name }: Project) =>
			`Could not restore the project "${name}"`,
		onSuccess: (restored) => {
			toast(`Project "${restored.name}" restored`);
		},
	});
	return (
		<Page title={project.name} icon={PROJECT_ICON}>
			<RefetchNotice name="project" error={refetchError} />
			<div className="flex flex-col items-start gap-3 rounded-lg border border-border p-4">
				<p className="text-sm text-muted-foreground">
					This project is in the trash with its documents and{" "}
					{countLabel(project.conversationCount, "conversation")}. Restore it to
					chat in it and edit its documents again, or delete it permanently from
					the{" "}
					<TextLink className="font-medium">
						<Link to="/trash">trash</Link>
					</TextLink>
					.
				</p>
				<Button
					size="sm"
					disabled={restore.isPending}
					onClick={() => restore.mutate(project)}
				>
					<ArchiveRestore />
					{restore.isPending ? "Restoring…" : "Restore"}
				</Button>
			</div>
		</Page>
	);
}

function ProjectView({
	project,
	refetchError,
	instructionsDraft,
	setInstructionsDraft,
}: {
	project: Project;
	refetchError: ApiError | null;
	instructionsDraft: InstructionsDraft;
	setInstructionsDraft: Dispatch<SetStateAction<InstructionsDraft>>;
}) {
	const { tab = "chats" } = route.useSearch({ select: validateProjectSearch });
	const navigate = route.useNavigate();
	// A draft the same as the saved text is left without a question, but must not
	// come back once that text has changed.
	useEffect(() => {
		if (tab !== "system-prompt") setInstructionsDraft(null);
	}, [tab, setInstructionsDraft]);
	return (
		<Page
			title={project.name}
			icon={PROJECT_ICON}
			actions={<ProjectActions project={project} />}
		>
			<RefetchNotice name="project" error={refetchError} />
			<NewChatComposer
				project={{ id: project.id, presetId: project.presetId }}
				draftKey={projectDraftKey(project.id)}
			/>
			<Tabs
				value={tab}
				onValueChange={(value) =>
					void navigate({
						search: validateProjectSearch({ tab: value }),
						replace: true,
					})
				}
				// Focusing another tab must not leave this one: its question about
				// unsaved changes gives the focus back to the tab clicked, which
				// would ask again.
				activationMode={tab === "system-prompt" ? "manual" : "automatic"}
				className="pt-2"
			>
				<TabsList
					onKeyDown={(event) => {
						// The key has chosen the tab. It must not also press the button
						// of the question about unsaved changes, focused meanwhile.
						if (event.key === "Enter" || event.key === " ") {
							event.preventDefault();
						}
					}}
				>
					<TabsTrigger value="chats">Chats</TabsTrigger>
					<TabsTrigger value="documents">Documents</TabsTrigger>
					<TabsTrigger value="system-prompt">System Prompt</TabsTrigger>
				</TabsList>
				<TabsContent value="chats">
					<ProjectConversations projectId={project.id} />
				</TabsContent>
				<TabsContent value="documents">
					<ProjectDocuments projectId={project.id} />
				</TabsContent>
				<TabsContent value="system-prompt">
					<ProjectSystemPrompt
						project={project}
						draft={instructionsDraft}
						setDraft={setInstructionsDraft}
					/>
				</TabsContent>
			</Tabs>
		</Page>
	);
}

export function ProjectPage({ projectId }: { projectId: string }) {
	const project = useQuery(projectQuery(projectId));
	const error = useKeptError(project.error, projectId);
	// Kept here while the project is in the trash, for when it is restored.
	const [instructionsDraft, setInstructionsDraft] =
		useState<InstructionsDraft>(null);
	if (project.data === undefined) {
		if (!project.isFetched || error === null) {
			return (
				<Page title="Loading…">
					<Placeholder>Loading the project…</Placeholder>
				</Page>
			);
		}
		return (
			<Page title="Project">
				{error.status === 404 ? (
					<Placeholder>This project does not exist.</Placeholder>
				) : (
					<LoadError message="Could not load the project" error={error} />
				)}
			</Page>
		);
	}
	if (project.data.deletedAt !== null) {
		return (
			<TrashedProjectView project={project.data} refetchError={project.error} />
		);
	}
	return (
		<ProjectView
			project={project.data}
			refetchError={project.error}
			instructionsDraft={instructionsDraft}
			setInstructionsDraft={setInstructionsDraft}
		/>
	);
}
