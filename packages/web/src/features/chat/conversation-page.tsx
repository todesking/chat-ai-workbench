import { DEFAULT_SUBMIT_KEY } from "@caw/shared";
import { useQuery } from "@tanstack/react-query";
import { getRouteApi } from "@tanstack/react-router";
import { Suspense, useCallback, useRef, useState } from "react";
import { appSettingsQuery } from "../../api/queries.ts";
import {
	LoadError,
	RefetchNotice,
} from "../../components/common/load-error.tsx";
import { Page, Placeholder } from "../../components/common/page.tsx";
import { useDocumentTitle } from "../../components/common/use-document-title.ts";
import { UNTITLED } from "../../lib/conversation-title.ts";
import { useMediaQuery, WIDE_LAYOUT_QUERY } from "../../lib/use-media-query.ts";
import { AsideFrame } from "./aside/aside-frame.tsx";
import { AsideOpenerContext } from "./aside/aside-opener.ts";
import { AsideInputProvider, AsidePane } from "./aside/aside-pane.tsx";
import { AskDialog } from "./aside/ask-dialog.tsx";
import { SelectionAsk } from "./aside/selection-ask.tsx";
import { takeFocusOnOpening } from "./composer/take-focus.ts";
import { ThreadComposer } from "./composer/thread-composer.tsx";
import {
	ConversationHeader,
	type ConversationMenuType,
} from "./conversation-header.tsx";
import { validateConversationSearch } from "./conversation-search.ts";
import { ConversationTocPanel } from "./conversation-toc-panel.tsx";
import { LazyGenerationDetailsSheet, LazyGenerationsSheet } from "./lazy.ts";
import { findMessageArticle } from "./message-elements.ts";
import { ThreadInputs } from "./thread-inputs.tsx";
import { type ThreadContext, ThreadMessages } from "./thread-messages.tsx";
import { useConversationChat } from "./use-conversation-chat.ts";
import { useConversationToc } from "./use-conversation-toc.ts";
import { useHeightProperty } from "./use-height-property.ts";
import { useOpeningReply } from "./use-opening-reply.ts";
import { useScrollToEnd } from "./use-scroll-to-end.ts";
import { useScrollToHit } from "./use-scroll-to-hit.ts";
import { useSearchHighlight } from "./use-search-highlight.ts";
import { useThreadScrollRestoration } from "./use-thread-scroll-restoration.ts";
import { useTocPanel } from "./use-toc-panel.ts";

const route = getRouteApi("/c/$conversationId");

export function ConversationRoute({ menu }: { menu: ConversationMenuType }) {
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
			menu={menu}
		/>
	);
}

export function ConversationPage({
	conversationId,
	messageId,
	asideId,
	hitId,
	searchQuery,
	menu,
}: {
	conversationId: string;
	messageId: string | undefined;
	asideId?: string;
	// From the search page: the message to scroll to and the terms to
	// highlight.
	hitId?: string;
	searchQuery?: string;
	menu: ConversationMenuType;
}) {
	const [sheet, setSheet] = useState<
		{ type: "generations" } | { type: "details"; generationId: string } | null
	>(null);
	const closeSheet = () => setSheet(null);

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
	const fresh = loaded && !conversation.isFetching;
	const openAt = useOpeningReply(main.path, hitId, fresh);
	const end = useScrollToEnd(
		main.path.length,
		main.leafLive?.content,
		main.generatingId !== null,
		fresh,
		restore,
		openAt,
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
		children: chat.children,
		enabled: loaded && (tocPanel.inline || tocPanel.sheetOpen),
		release: end.release,
	});
	// Until it is loaded, the `Page` shown instead sets the title.
	useDocumentTitle(conversation.data && (conversation.data.title ?? UNTITLED));

	if (conversation.isPending) {
		return (
			<Page title="Loading…">
				<Placeholder>Loading the conversation…</Placeholder>
			</Page>
		);
	}
	if (conversation.data === undefined) {
		return (
			<Page title="Conversation">
				{conversation.error.status === 404 ? (
					<Placeholder>This conversation does not exist.</Placeholder>
				) : (
					<LoadError
						message="Could not load the conversation"
						error={conversation.error}
					/>
				)}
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
		onShowDetails: (generationId) =>
			setSheet({ type: "details", generationId }),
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
					<ThreadInputs thread={main}>
						<section
							ref={mainColumn}
							aria-label="Main thread"
							className="min-w-0 flex-1 overflow-y-auto contain-scrolling"
						>
							<div className="mx-auto flex min-h-full w-full max-w-3xl flex-col">
								<ConversationHeader
									ref={headerRef}
									conversation={conversation.data}
									searchQuery={searchQuery}
									tocPressed={tocPanel.pressed}
									onToggleToc={tocPanel.toggle}
									onShowGenerations={() => setSheet({ type: "generations" })}
									menu={menu}
								/>
								<div className="flex flex-1 flex-col gap-6 px-6 pt-4 pb-6">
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
										autoFocus={takeFocusOnOpening}
										draftKey={main.draftKey}
									/>
								</div>
							</div>
						</section>
					</ThreadInputs>
					<ConversationTocPanel panel={tocPanel} toc={toc} />
					{pane !== null && (
						<AsideInputProvider pane={pane}>
							<ThreadInputs thread={pane.thread}>
								<AsideFrame wide={wide} onClose={chat.closeAside}>
									<AsidePane
										pane={pane}
										fresh={fresh}
										context={threadContext}
										onShowSource={showOnMain}
										onClose={chat.closeAside}
									/>
								</AsideFrame>
							</ThreadInputs>
						</AsideInputProvider>
					)}
					<SelectionAsk />
					{/* Out of the pane's frame, which changes with the width. */}
					{chat.newAside !== null && (
						<AskDialog newAside={chat.newAside} submitKey={submitKey} />
					)}
					<Suspense fallback={null}>
						{sheet?.type === "details" && (
							<LazyGenerationDetailsSheet
								generationId={sheet.generationId}
								onClose={closeSheet}
							/>
						)}
						{sheet?.type === "generations" && (
							<LazyGenerationsSheet
								conversationId={conversationId}
								onClose={closeSheet}
							/>
						)}
					</Suspense>
				</div>
			</div>
		</AsideOpenerContext>
	);
}
