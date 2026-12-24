import { useQuery } from "@tanstack/react-query";
import { getRouteApi } from "@tanstack/react-router";
import { Suspense, useCallback, useRef, useState } from "react";
import { AsideFrame } from "../components/chat/aside-frame.tsx";
import { AsideOpenerContext } from "../components/chat/aside-opener.ts";
import {
	AsideInputProvider,
	AsidePane,
} from "../components/chat/aside-pane.tsx";
import { ConversationHeader } from "../components/chat/conversation-header.tsx";
import { ConversationTocPanel } from "../components/chat/conversation-toc-panel.tsx";
import { LazyGenerationDetailsSheet } from "../components/chat/lazy.ts";
import { findMessageArticle } from "../components/chat/message-elements.ts";
import { SelectionAsk } from "../components/chat/selection-ask.tsx";
import { ThreadComposer } from "../components/chat/thread-composer.tsx";
import {
	type ThreadContext,
	ThreadMessages,
} from "../components/chat/thread-messages.tsx";
import { useConversationChat } from "../components/chat/use-conversation-chat.ts";
import { useConversationToc } from "../components/chat/use-conversation-toc.ts";
import { useHeightProperty } from "../components/chat/use-height-property.ts";
import { useScrollToEnd } from "../components/chat/use-scroll-to-end.ts";
import { useScrollToHit } from "../components/chat/use-scroll-to-hit.ts";
import { useSearchHighlight } from "../components/chat/use-search-highlight.ts";
import { useThreadScrollRestoration } from "../components/chat/use-thread-scroll-restoration.ts";
import { useTocPanel } from "../components/chat/use-toc-panel.ts";
import { RefetchNotice } from "../components/common/load-error.tsx";
import { Page, Placeholder } from "../components/common/page.tsx";
import { useDocumentTitle } from "../components/common/use-document-title.ts";
import { conversationDraftKey } from "../lib/composer-draft.ts";
import { validateConversationSearch } from "../lib/conversation-search.ts";
import { UNTITLED } from "../lib/conversation-title.ts";
import { appSettingsQuery, DEFAULT_SUBMIT_KEY } from "../lib/queries.ts";
import { useMediaQuery, WIDE_LAYOUT_QUERY } from "../lib/use-media-query.ts";

const route = getRouteApi("/c/$conversationId");

export function ConversationRoute() {
	const { conversationId } = route.useParams();
	// The router keeps unvalidated keys from the URL alongside the validated
	// ones, so the search is validated again here.
	const { m, aside, hit, q } = route.useSearch({
		select: validateConversationSearch,
	});
	return (
		<ConversationPage
			key={conversationId}
			conversationId={conversationId}
			messageId={m}
			asideId={aside}
			hitId={hit}
			searchQuery={q}
		/>
	);
}

export function ConversationPage({
	conversationId,
	messageId,
	asideId,
	hitId,
	searchQuery,
}: {
	conversationId: string;
	messageId: string | undefined;
	asideId?: string;
	// From the search page: the message to scroll to and the terms to
	// highlight.
	hitId?: string;
	searchQuery?: string;
}) {
	const [detailsId, setDetailsId] = useState<string | null>(null);

	const chat = useConversationChat(conversationId, { messageId, asideId });
	const { conversation, main, pane } = chat;
	const loaded = conversation.data !== undefined;
	const settings = useQuery(appSettingsQuery);
	const submitKey = settings.data?.ui.submitKey ?? DEFAULT_SUBMIT_KEY;
	const mainColumn = useRef<HTMLElement>(null);
	const mainHeader = useRef<HTMLElement>(null);
	const headerHeight = useHeightProperty("--thread-header-height");
	const headerRef = useCallback(
		(element: HTMLElement | null) => {
			mainHeader.current = element;
			return headerHeight(element);
		},
		[headerHeight],
	);
	const restore = useThreadScrollRestoration(conversationId, mainColumn);
	const end = useScrollToEnd(
		main.path.length,
		main.leafLive?.content,
		main.generatingId !== null,
		restore,
	);
	useScrollToHit(hitId, loaded);
	useSearchHighlight(searchQuery);
	const composer = useHeightProperty("--composer-height");
	const wide = useMediaQuery(WIDE_LAYOUT_QUERY);
	const tocPanel = useTocPanel({ wide, asideShown: pane !== null });
	const toc = useConversationToc({
		thread: mainColumn,
		header: mainHeader,
		messages: main.path,
		enabled: loaded && (tocPanel.inline || tocPanel.sheetOpen),
		release: end.release,
	});
	// Until it is loaded, the `Page` shown instead sets the title.
	useDocumentTitle(conversation.data && (conversation.data.title ?? UNTITLED));

	if (conversation.isPending) {
		return (
			<Page title="Loading...">
				<Placeholder>Loading the conversation...</Placeholder>
			</Page>
		);
	}
	if (conversation.data === undefined) {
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

	// Scrolls the main thread to a message shown on it.
	const showOnMain = (id: string) => {
		if (!main.path.some((message) => message.id === id)) return;
		if (mainColumn.current === null) return;
		const article = findMessageArticle(mainColumn.current, id);
		if (article === undefined) return;
		end.release();
		article.scrollIntoView({ block: "start", behavior: "smooth" });
	};

	const threadContext: ThreadContext = {
		submitKey,
		liveOf: chat.liveOf,
		parentOf: chat.parentOf,
		asideGroupsOf: chat.asideGroupsOf,
		onShowAside: chat.showAside,
		onShowDetails: setDetailsId,
	};

	return (
		<AsideOpenerContext value={chat.openAside}>
			<div className="flex h-full flex-col">
				<RefetchNotice
					name="conversation"
					error={conversation.error}
					className="mx-6 mt-3"
				/>
				<div className="flex min-h-0 flex-1">
					<section
						ref={mainColumn}
						aria-label="Main thread"
						className="min-w-0 flex-1 overflow-y-auto"
					>
						<div className="mx-auto flex min-h-full w-full max-w-3xl flex-col">
							<ConversationHeader
								ref={headerRef}
								conversation={conversation.data}
								searchQuery={searchQuery}
								tocPressed={tocPanel.pressed}
								onToggleToc={tocPanel.toggle}
							/>
							<div className="flex flex-1 flex-col gap-6 px-6 pb-6">
								<ThreadMessages thread={main} context={threadContext} />
								<div ref={end.ref} />
							</div>
							<div
								ref={composer}
								className="sticky bottom-0 z-10 bg-background px-6 pb-6"
							>
								<ThreadComposer
									thread={main}
									submitKey={submitKey}
									autoFocus
									draftKey={conversationDraftKey(conversationId)}
								/>
							</div>
						</div>
					</section>
					<ConversationTocPanel panel={tocPanel} toc={toc} />
					{pane !== null && (
						<AsideInputProvider conversationId={conversationId} pane={pane}>
							<AsideFrame wide={wide} onClose={chat.closeAside}>
								<AsidePane
									pane={pane}
									context={threadContext}
									onShowSource={showOnMain}
									onClose={chat.closeAside}
								/>
							</AsideFrame>
						</AsideInputProvider>
					)}
					<SelectionAsk />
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
			</div>
		</AsideOpenerContext>
	);
}
