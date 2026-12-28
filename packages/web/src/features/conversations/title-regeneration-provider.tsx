import { useQueryClient } from "@tanstack/react-query";
import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { invalidateChanged } from "../../api/changed-queries.ts";
import { subscribeGeneration } from "../../api/generation-stream.ts";
import { regenerateTitle } from "../../api/mutations.ts";
import type { ConversationSummary } from "../../api/types.ts";
import { useAppMutation } from "../../api/use-app-mutation.ts";
import { UNTITLED } from "../../lib/conversation-title.ts";
import { errorToast } from "../../lib/error-toast.ts";
import { titleRegenerationError } from "./title-regeneration.ts";

const failureTitle = ({ title }: ConversationSummary) =>
	`Could not regenerate the title of "${title ?? UNTITLED}"`;

type TitleRegeneration = {
	// The conversations whose title is being regenerated.
	running: ReadonlySet<string>;
	start: (conversation: ConversationSummary) => void;
};

const TitleRegenerationContext = createContext<TitleRegeneration | null>(null);

export function useTitleRegeneration(): TitleRegeneration {
	const titles = useContext(TitleRegenerationContext);
	if (titles === null) throw new Error("No TitleRegenerationProvider");
	return titles;
}

// Starts title regenerations and follows them until they end, refreshing the
// conversation list and the conversation afterwards. In the layout, so that all
// menus share them and they go on when a menu or the page goes away.
export function TitleRegenerationProvider({
	children,
}: {
	children: ReactNode;
}) {
	const queryClient = useQueryClient();
	const [running, setRunning] = useState<ReadonlySet<string>>(() => new Set());
	const subscriptions = useRef(new Map<string, () => void>());

	useEffect(() => {
		const current = subscriptions.current;
		return () => {
			for (const close of current.values()) close();
			current.clear();
		};
	}, []);

	const setRunningFor = useCallback((id: string, value: boolean) => {
		setRunning((previous) => {
			const next = new Set(previous);
			if (value) next.add(id);
			else next.delete(id);
			return next;
		});
	}, []);

	const mutation = useAppMutation({
		...regenerateTitle,
		failureTitle,
		onMutate: ({ id }) => setRunningFor(id, true),
		onError: (_error, { id }) => setRunningFor(id, false),
		onSuccess: (generation, conversation) => {
			const conversationId = conversation.id;
			let ended = false;
			const close = subscribeGeneration(generation.id, {
				onEvent: (event) => {
					const message = titleRegenerationError(event);
					if (message === null) return;
					errorToast(failureTitle(conversation), message);
				},
				onEnd: () => {
					ended = true;
					subscriptions.current.delete(conversationId);
					setRunningFor(conversationId, false);
					void invalidateChanged(
						queryClient,
						{ type: "conversation", id: conversationId, detail: true },
						{ type: "generation", id: generation.id, conversationId },
					);
				},
			});
			if (!ended) subscriptions.current.set(conversationId, close);
		},
	});

	const { mutate } = mutation;
	const start = useCallback(
		(conversation: ConversationSummary) => mutate(conversation),
		[mutate],
	);
	const titles = useMemo(() => ({ running, start }), [running, start]);
	return (
		<TitleRegenerationContext value={titles}>
			{children}
		</TitleRegenerationContext>
	);
}
