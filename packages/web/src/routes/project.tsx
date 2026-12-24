import {
	useInfiniteQuery,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { getRouteApi, Link, useNavigate } from "@tanstack/react-router";
import { ArchiveRestore, Ellipsis, Settings } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { NewChatComposer } from "../components/chat/new-chat-composer.tsx";
import { LoadError, RefetchNotice } from "../components/common/load-error.tsx";
import { Page, Placeholder } from "../components/common/page.tsx";
import { UNTITLED } from "../components/conversations/conversation-list.tsx";
import { ProjectDocuments } from "../components/projects/project-documents.tsx";
import { ProjectSettingsDialog } from "../components/projects/project-settings-dialog.tsx";
import { ConfirmDialog } from "../components/settings/confirm-dialog.tsx";
import { Button } from "../components/ui/button.tsx";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "../components/ui/dropdown-menu.tsx";
import {
	Tabs,
	TabsContent,
	TabsList,
	TabsTrigger,
} from "../components/ui/tabs.tsx";
import { type ApiError, apiCall, client } from "../lib/api.ts";
import type { Project } from "../lib/api-types.ts";
import { projectDraftKey } from "../lib/composer-draft.ts";
import { countLabel } from "../lib/message-text.ts";
import { formatUpdatedAt } from "../lib/project-documents.ts";
import { validateProjectSearch } from "../lib/project-search.ts";
import {
	projectConversationsQuery,
	projectQuery,
	queryKeys,
} from "../lib/queries.ts";
import { useLoadMore } from "../lib/use-load-more.ts";

const route = getRouteApi("/p/$projectId");

export function ProjectRoute() {
	const { projectId } = route.useParams();
	return <ProjectPage key={projectId} projectId={projectId} />;
}

function ProjectConversations({ projectId }: { projectId: string }) {
	const list = useInfiniteQuery(projectConversationsQuery(projectId));
	const more = useLoadMore(queryKeys.projectConversations(projectId), list);
	if (list.isPending) return <Placeholder>Loading...</Placeholder>;
	const loadError = (
		<LoadError message="Could not load the conversations" error={list.error} />
	);
	if (list.data === undefined) return loadError;
	const items = list.data.pages.flatMap((page) => page.items);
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
									{formatUpdatedAt(conversation.updatedAt)}
								</span>
							</Link>
						</li>
					);
				})}
			</ul>
			{loadError}
			{list.hasNextPage && (
				<Button
					variant="ghost"
					size="sm"
					className="self-center"
					disabled={more.loading}
					onClick={() => void more.loadMore()}
				>
					{more.loading ? "Loading..." : "Load more"}
				</Button>
			)}
		</div>
	);
}

function useDeleteProject(project: Project) {
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	return useMutation({
		mutationFn: () =>
			apiCall(
				client.api.projects[":id"].$delete({ param: { id: project.id } }),
			),
		// Errors are shown in the dialog.
		meta: { suppressErrorToast: true },
		onSuccess: async () => {
			await navigate({ to: "/" });
			queryClient.removeQueries({ queryKey: queryKeys.project(project.id) });
			void queryClient.invalidateQueries({ queryKey: queryKeys.projects });
			void queryClient.invalidateQueries({
				queryKey: queryKeys.conversations,
			});
			toast(`Project "${project.name}" moved to the trash`);
		},
	});
}

function ProjectActions({ project }: { project: Project }) {
	const [editing, setEditing] = useState(false);
	const [deleting, setDeleting] = useState(false);
	const remove = useDeleteProject(project);
	return (
		<div className="flex shrink-0 items-center gap-1">
			<Button variant="outline" size="sm" onClick={() => setEditing(true)}>
				<Settings />
				Settings
			</Button>
			<DropdownMenu>
				<DropdownMenuTrigger asChild>
					<Button variant="ghost" size="icon-sm" aria-label="Project actions">
						<Ellipsis />
					</Button>
				</DropdownMenuTrigger>
				<DropdownMenuContent align="end">
					<DropdownMenuItem
						variant="destructive"
						onSelect={() => setDeleting(true)}
					>
						Delete project
					</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>
			{editing && (
				<ProjectSettingsDialog project={project} onOpenChange={setEditing} />
			)}
			{deleting && (
				<ConfirmDialog
					title={`Delete "${project.name}"?`}
					description={
						<>
							The project is moved to the trash with its documents and{" "}
							{countLabel(project.conversationCount, "conversation")}. You can
							restore it from the trash.
						</>
					}
					confirmLabel="Delete project"
					onConfirm={() => remove.mutateAsync()}
					onOpenChange={setDeleting}
				/>
			)}
		</div>
	);
}

function useRestoreProject(project: Project) {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: () =>
			apiCall(
				client.api.projects[":id"].restore.$post({
					param: { id: project.id },
				}),
			),
		onSuccess: (restored) => {
			queryClient.setQueryData(queryKeys.project(project.id), restored);
			toast(`Project "${restored.name}" restored`);
		},
		onSettled: () => {
			void queryClient.invalidateQueries({ queryKey: queryKeys.projects });
			void queryClient.invalidateQueries({
				queryKey: queryKeys.conversations,
			});
		},
	});
}

// A project in the trash can only be restored.
function TrashedProjectView({
	project,
	refetchError,
}: {
	project: Project;
	refetchError: ApiError | null;
}) {
	const restore = useRestoreProject(project);
	return (
		<Page title={project.name}>
			<RefetchNotice name="project" error={refetchError} />
			<div className="flex flex-col items-start gap-3 rounded-lg border border-border p-4">
				<p className="text-sm text-muted-foreground">
					This project is in the trash with its documents and{" "}
					{countLabel(project.conversationCount, "conversation")}. Restore it to
					chat in it and edit its documents again, or delete it permanently from
					the{" "}
					<Link
						to="/trash"
						className="font-medium text-primary underline-offset-4 hover:underline"
					>
						trash
					</Link>
					.
				</p>
				<Button
					size="sm"
					disabled={restore.isPending}
					onClick={() => restore.mutate()}
				>
					<ArchiveRestore />
					{restore.isPending ? "Restoring..." : "Restore"}
				</Button>
			</div>
		</Page>
	);
}

function ProjectView({
	project,
	refetchError,
}: {
	project: Project;
	refetchError: ApiError | null;
}) {
	const { tab = "chats" } = route.useSearch({ select: validateProjectSearch });
	const navigate = route.useNavigate();
	return (
		<Page title={project.name} actions={<ProjectActions project={project} />}>
			<RefetchNotice name="project" error={refetchError} />
			<NewChatComposer
				project={{ id: project.id, presetId: project.presetId }}
				draftKey={projectDraftKey(project.id)}
			/>
			<Tabs
				value={tab}
				onValueChange={(value) =>
					void navigate({
						search: value === "documents" ? { tab: "documents" } : {},
						replace: true,
					})
				}
				className="pt-2"
			>
				<TabsList>
					<TabsTrigger value="chats">Chats</TabsTrigger>
					<TabsTrigger value="documents">Documents</TabsTrigger>
				</TabsList>
				<TabsContent value="chats">
					<ProjectConversations projectId={project.id} />
				</TabsContent>
				<TabsContent value="documents">
					<ProjectDocuments projectId={project.id} />
				</TabsContent>
			</Tabs>
		</Page>
	);
}

export function ProjectPage({ projectId }: { projectId: string }) {
	const project = useQuery(projectQuery(projectId));
	if (project.isPending) {
		return (
			<Page title="Loading...">
				<Placeholder>Loading the project...</Placeholder>
			</Page>
		);
	}
	if (project.data === undefined) {
		return (
			<Page title="Project">
				<Placeholder>
					{project.error.status === 404
						? "This project does not exist."
						: `Failed to load the project: ${project.error.message}`}
				</Placeholder>
			</Page>
		);
	}
	if (project.data.deletedAt !== null) {
		return (
			<TrashedProjectView project={project.data} refetchError={project.error} />
		);
	}
	return <ProjectView project={project.data} refetchError={project.error} />;
}
