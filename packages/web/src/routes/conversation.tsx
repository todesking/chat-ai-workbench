import { useQuery } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import { Activity } from "lucide-react";
import { Suspense, useState } from "react";
import { Composer } from "../components/chat/composer.tsx";
import { ComposerSettings } from "../components/chat/composer-settings.tsx";
import { messageActions } from "../components/chat/message-actions.ts";
import { MessageEditor } from "../components/chat/message-editor.tsx";
import { MessageView } from "../components/chat/message-view.tsx";
import { RegenerateDialog } from "../components/chat/regenerate-dialog.tsx";
import { useComposerHeight } from "../components/chat/use-composer-height.ts";
import { useConversationChat } from "../components/chat/use-conversation-chat.ts";
import { useScrollToEnd } from "../components/chat/use-scroll-to-end.ts";
import { UNTITLED } from "../components/conversations/conversation-list.tsx";
import { Page, Placeholder } from "../components/layout/page.tsx";
import { LazyGenerationDetailsSheet } from "../components/settings/lazy.ts";
import { Button } from "../components/ui/button.tsx";
import { errorMessage } from "../lib/api.ts";
import { validateConversationSearch } from "../lib/conversation-search.ts";
import { messageText } from "../lib/message-text.ts";
import { appSettingsQuery, DEFAULT_SUBMIT_KEY } from "../lib/queries.ts";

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

export function ConversationPage({
	conversationId,
	messageId,
}: {
	conversationId: string;
	messageId: string | undefined;
}) {
	const [editingId, setEditingId] = useState<string | null>(null);
	const [regenerating, setRegenerating] = useState<{
		parentId: string;
		generationId: string;
	} | null>(null);
	const [detailsId, setDetailsId] = useState<string | null>(null);

	const chat = useConversationChat(conversationId, messageId, {
		onActiveLeafChange: () => setEditingId(null),
	});
	const { conversation, path, generatingId, effective } = chat;
	const settings = useQuery(appSettingsQuery);
	const submitKey = settings.data?.ui.submitKey ?? DEFAULT_SUBMIT_KEY;
	const end = useScrollToEnd(path.length, chat.leafLive?.content);
	const composer = useComposerHeight();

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
				<h1 className="truncate text-xl font-semibold">
					{conversation.data.title ?? UNTITLED}
				</h1>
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
						live={chat.liveOf(message)}
						siblings={chat.siblingNavigation(message)}
						actions={messageActions(message, {
							live: chat.liveOf(message),
							parent: chat.parentOf(message),
							busy: generatingId !== null || chat.posting,
							edit: (target) => setEditingId(target.id),
							regenerate: chat.regenerate,
							regenerateWithSettings: setRegenerating,
							showDetails: setDetailsId,
						})}
						editor={
							editingId === message.id ? (
								<MessageEditor
									initialText={messageText(message.content)}
									submitKey={submitKey}
									onSubmit={(text) => chat.submitEdit(message, text)}
									onCancel={() => setEditingId(null)}
									disabled={generatingId !== null}
								/>
							) : undefined
						}
					/>
				))}
				<div ref={end} />
			</div>
			<div
				ref={composer}
				className="sticky bottom-0 z-10 bg-background px-6 pb-6"
			>
				<Composer
					submitKey={submitKey}
					onSubmit={chat.send}
					toolbar={
						<ComposerSettings
							base={effective.data?.settings}
							loading={effective.isPending}
							error={
								effective.error === null ? null : errorMessage(effective.error)
							}
							patch={chat.settingsPatch}
							onPatchChange={chat.setSettingsPatch}
						/>
					}
					generating={generatingId !== null}
					stopping={chat.stopping}
					onStop={chat.stop}
					autoFocus
				/>
			</div>
			{regenerating !== null && (
				<RegenerateDialog
					conversationId={conversationId}
					target={regenerating}
					onSubmit={(generate) =>
						chat.regenerateWithSettings(regenerating, generate)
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
