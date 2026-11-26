import type { JsonObject } from "@caw/core/settings";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getRouteApi, Link, useNavigate } from "@tanstack/react-router";
import { Activity } from "lucide-react";
import {
	Suspense,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { Composer } from "../components/chat/composer.tsx";
import { ComposerSettings } from "../components/chat/composer-settings.tsx";
import { messageActions } from "../components/chat/message-actions.ts";
import { MessageEditor } from "../components/chat/message-editor.tsx";
import { MessageView } from "../components/chat/message-view.tsx";
import { RegenerateDialog } from "../components/chat/regenerate-dialog.tsx";
import {
	type GenerationEndHandler,
	useGenerationStreams,
} from "../components/chat/use-generation-streams.ts";
import { UNTITLED } from "../components/conversations/conversation-list.tsx";
import { Page, Placeholder } from "../components/layout/page.tsx";
import { LazyGenerationDetailsSheet } from "../components/settings/lazy.ts";
import { Button } from "../components/ui/button.tsx";
import { errorMessage } from "../lib/api.ts";
import type {
	ConversationDetail,
	Message,
	PostMessagesBody,
} from "../lib/api-types.ts";
import {
	abortGeneration,
	addPostedMessages,
	editMessageBody,
	postMessages,
	regenerateBody,
	sameSettingsRegenerateBody,
	setActiveLeaf,
	userMessageBody,
} from "../lib/chat-api.ts";
import { validateConversationSearch } from "../lib/conversation-search.ts";
import {
	childrenByParent,
	leafAfterSwitch,
	visiblePath,
} from "../lib/conversation-tree.ts";
import { messageText } from "../lib/message-text.ts";
import {
	appSettingsQuery,
	conversationQuery,
	DEFAULT_SUBMIT_KEY,
	effectiveSettingsQuery,
	queryKeys,
} from "../lib/queries.ts";
import { generateRequest } from "../lib/settings-form.ts";

export const TITLE_POLL_INTERVAL_MS = 2000;
export const TITLE_POLL_TIMEOUT_MS = 30_000;

const route = getRouteApi("/c/$conversationId");

export function ConversationRoute() {
	const { conversationId } = route.useParams();
	// The router keeps unvalidated keys from the URL alongside the validated
	// ones, so the search is validated again here.
	const { m } = route.useSearch({ select: validateConversationSearch });
	return (
		<ConversationPage
			key={conversationId}
			conversationId={conversationId}
			messageId={m}
		/>
	);
}

// Scrolls to the end when messages are added, and while content streams in
// as long as the end is in view.
function useScrollToEnd(messageCount: number, contentVersion: unknown) {
	const end = useRef<HTMLDivElement | null>(null);
	const atEnd = useRef(true);
	const lastCount = useRef(0);

	const endRef = useCallback((element: HTMLDivElement | null) => {
		end.current = element;
		if (element === null || typeof IntersectionObserver === "undefined") {
			return;
		}
		const observer = new IntersectionObserver((entries) => {
			atEnd.current = entries.some((entry) => entry.isIntersecting);
		});
		observer.observe(element);
		return () => {
			observer.disconnect();
			end.current = null;
		};
	}, []);

	// biome-ignore lint/correctness/useExhaustiveDependencies: contentVersion only triggers the effect
	useLayoutEffect(() => {
		const added = messageCount !== lastCount.current;
		lastCount.current = messageCount;
		if (added || atEnd.current) end.current?.scrollIntoView({ block: "end" });
	}, [messageCount, contentVersion]);

	return endRef;
}

export function ConversationPage({
	conversationId,
	messageId,
}: {
	conversationId: string;
	messageId: string | undefined;
}) {
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const [titleDeadline, setTitleDeadline] = useState<number | null>(null);
	const [editingId, setEditingId] = useState<string | null>(null);
	// Unsent changes to the generation settings, kept as a merge patch so
	// that they follow branch switches.
	const [settingsPatch, setSettingsPatch] = useState<JsonObject>({});
	const [regenerating, setRegenerating] = useState<{
		parentId: string;
		generationId: string;
	} | null>(null);
	const [detailsId, setDetailsId] = useState<string | null>(null);

	const conversation = useQuery({
		...conversationQuery(conversationId),
		refetchInterval: (query) =>
			titleDeadline !== null &&
			query.state.data?.title === null &&
			Date.now() < titleDeadline
				? TITLE_POLL_INTERVAL_MS
				: false,
	});
	const settings = useQuery(appSettingsQuery);
	const submitKey = settings.data?.ui.submitKey ?? DEFAULT_SUBMIT_KEY;

	const path = useMemo(
		() =>
			conversation.data === undefined
				? []
				: visiblePath(
						conversation.data.messages,
						conversation.data.activeLeafId,
						messageId,
					),
		[conversation.data, messageId],
	);
	const children = useMemo(
		() => childrenByParent(conversation.data?.messages ?? []),
		[conversation.data],
	);
	const byId = useMemo(
		() => new Map(conversation.data?.messages.map((m) => [m.id, m])),
		[conversation.data],
	);

	const streamingIds = path.flatMap((message) =>
		message.role === "assistant" &&
		message.status === "streaming" &&
		message.generationId !== null
			? [message.generationId]
			: [],
	);

	const refresh = () => {
		void queryClient.invalidateQueries({
			queryKey: queryKeys.conversation(conversationId),
		});
		void queryClient.invalidateQueries({
			queryKey: queryKeys.conversationList,
		});
	};

	const onStreamEnd: GenerationEndHandler = (_id, _reason, lastEvent) => {
		const current = queryClient.getQueryData<ConversationDetail>(
			queryKeys.conversation(conversationId),
		);
		// Titles are generated after the first reply; poll until one appears.
		if (lastEvent?.type === "finished" && current?.title === null) {
			setTitleDeadline(Date.now() + TITLE_POLL_TIMEOUT_MS);
		}
		refresh();
	};
	const live = useGenerationStreams(streamingIds, onStreamEnd);

	const title = conversation.data?.title ?? null;
	const previousTitle = useRef(title);
	useEffect(() => {
		if (previousTitle.current === null && title !== null) {
			void queryClient.invalidateQueries({
				queryKey: queryKeys.conversationList,
			});
		}
		previousTitle.current = title;
	}, [title, queryClient]);

	const leaf = path.at(-1);
	const effective = useQuery({
		...effectiveSettingsQuery(conversationId, leaf?.id ?? null),
		enabled: conversation.data !== undefined,
	});
	const leafLive =
		leaf?.generationId == null ? undefined : live[leaf.generationId];
	const generatingId =
		leaf?.role === "assistant" &&
		leaf.status === "streaming" &&
		leaf.generationId !== null &&
		(leafLive === undefined || leafLive.status === "streaming")
			? leaf.generationId
			: null;

	// `?m=` overrides the active leaf, so drop it once the active leaf moves.
	const clearFocus = () => {
		if (messageId === undefined) return;
		void navigate({
			to: "/c/$conversationId",
			params: { conversationId },
			search: {},
			replace: true,
		});
	};

	// A function body is resolved first, so that failing to build the request
	// is shown like a failed post.
	const post = useMutation({
		mutationFn: async (
			body: PostMessagesBody | (() => Promise<PostMessagesBody>),
		) =>
			postMessages(
				conversationId,
				typeof body === "function" ? await body() : body,
			),
		onSuccess: (result) => {
			addPostedMessages(queryClient, conversationId, result);
			void queryClient.invalidateQueries({
				queryKey: queryKeys.conversationList,
			});
			setEditingId(null);
			clearFocus();
		},
	});

	const switchKey = ["switch-branch", conversationId];
	const switchBranch = useMutation({
		mutationKey: switchKey,
		mutationFn: (leafId: string) => setActiveLeaf(conversationId, leafId),
		onMutate: async (leafId) => {
			const key = queryKeys.conversation(conversationId);
			await queryClient.cancelQueries({ queryKey: key });
			queryClient.setQueryData<ConversationDetail>(key, (old) =>
				old === undefined ? old : { ...old, activeLeafId: leafId },
			);
			setEditingId(null);
			clearFocus();
		},
		// Refetch once the last switch settles so that a refetch which raced
		// with the PATCH cannot leave a stale active leaf behind.
		onSettled: () => {
			if (queryClient.isMutating({ mutationKey: switchKey }) > 1) return;
			void queryClient.invalidateQueries({
				queryKey: queryKeys.conversation(conversationId),
			});
		},
	});

	const selectSibling = (siblings: readonly Message[], index: number) => {
		const target = siblings[index];
		if (target === undefined || conversation.data === undefined) return;
		const leafId = leafAfterSwitch(conversation.data.messages, target.id);
		if (leafId !== undefined) switchBranch.mutate(leafId);
	};

	const stop = useMutation({
		mutationFn: abortGeneration,
		onSettled: refresh,
	});

	const liveOf = (message: Message) =>
		message.generationId === null ? undefined : live[message.generationId];

	const siblingNavigation = (message: Message) => {
		const siblings = children.get(message.parentId) ?? [];
		const index = siblings.findIndex((s) => s.id === message.id);
		return {
			index,
			count: siblings.length,
			onSelect: (next: number) => selectSibling(siblings, next),
		};
	};

	const contentVersion = leafLive?.content;
	const end = useScrollToEnd(path.length, contentVersion);

	if (conversation.isPending) {
		return (
			<Page title="Loading...">
				<Placeholder>Loading the conversation...</Placeholder>
			</Page>
		);
	}
	if (conversation.isError) {
		return (
			<Page title="Conversation">
				<Placeholder>
					{conversation.error.status === 404
						? "This conversation does not exist."
						: `Failed to load the conversation: ${conversation.error.message}`}
				</Placeholder>
			</Page>
		);
	}

	return (
		<div className="mx-auto flex min-h-full w-full max-w-3xl flex-col">
			<header className="sticky top-0 z-10 flex items-center justify-between gap-4 bg-background px-6 pt-6 pb-3">
				<h1 className="truncate text-xl font-semibold">{title ?? UNTITLED}</h1>
				<Button asChild variant="ghost" size="sm" className="shrink-0">
					<Link to="/generations" search={{ conversationId }}>
						<Activity />
						Generations
					</Link>
				</Button>
			</header>
			<div className="flex flex-1 flex-col gap-6 px-6 pb-6">
				{path.map((message) => (
					<MessageView
						key={message.id}
						message={message}
						live={liveOf(message)}
						siblings={siblingNavigation(message)}
						actions={messageActions(message, {
							live: liveOf(message),
							parent:
								message.parentId === null
									? undefined
									: byId.get(message.parentId),
							busy: generatingId !== null || post.isPending,
							edit: (target) => setEditingId(target.id),
							regenerate: (target) =>
								post.mutate(() =>
									sameSettingsRegenerateBody(
										queryClient,
										conversationId,
										target,
									),
								),
							regenerateWithSettings: setRegenerating,
							showDetails: setDetailsId,
						})}
						editor={
							editingId === message.id ? (
								<MessageEditor
									initialText={messageText(message.content)}
									submitKey={submitKey}
									onSubmit={(text) =>
										post.mutateAsync(editMessageBody(message, text))
									}
									onCancel={() => setEditingId(null)}
									disabled={generatingId !== null}
								/>
							) : undefined
						}
					/>
				))}
				<div ref={end} />
			</div>
			<div className="sticky bottom-0 bg-background px-6 pb-6">
				<Composer
					submitKey={submitKey}
					onSubmit={async (text) => {
						await post.mutateAsync(
							userMessageBody(
								leaf?.id ?? null,
								text,
								generateRequest(settingsPatch),
							),
						);
						setSettingsPatch({});
					}}
					toolbar={
						<ComposerSettings
							base={effective.data?.settings}
							loading={effective.isPending}
							error={
								effective.error === null ? null : errorMessage(effective.error)
							}
							patch={settingsPatch}
							onPatchChange={setSettingsPatch}
						/>
					}
					generating={generatingId !== null}
					stopping={stop.isPending}
					onStop={() => {
						if (generatingId !== null) stop.mutate(generatingId);
					}}
					autoFocus
				/>
			</div>
			{regenerating !== null && (
				<RegenerateDialog
					conversationId={conversationId}
					target={regenerating}
					onSubmit={(generate) =>
						post.mutateAsync(regenerateBody(regenerating, generate))
					}
					onClose={() => setRegenerating(null)}
				/>
			)}
			{detailsId !== null && (
				<Suspense fallback={null}>
					<LazyGenerationDetailsSheet
						generationId={detailsId}
						onOpenChange={(open) => {
							if (!open) setDetailsId(null);
						}}
					/>
				</Suspense>
			)}
		</div>
	);
}
