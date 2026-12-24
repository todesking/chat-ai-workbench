import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { invalidateChanged } from "../../lib/changed-queries.ts";
import { subscribeGeneration } from "../../lib/generation-stream.ts";
import { regenerateTitle } from "../../lib/mutations.ts";
import { titleRegenerationError } from "../../lib/title-regeneration.ts";

// Starts title regenerations and follows them until they end, refreshing the
// conversation list and the conversation afterwards. `running` holds the
// conversations whose title is being regenerated.
export function useTitleRegeneration() {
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

	const mutation = useMutation({
		...regenerateTitle,
		onMutate: (conversationId) => setRunningFor(conversationId, true),
		onError: (_error, conversationId) => setRunningFor(conversationId, false),
		onSuccess: (generation, conversationId) => {
			let ended = false;
			const close = subscribeGeneration(generation.id, {
				onEvent: (event) => {
					const message = titleRegenerationError(event);
					if (message !== null) toast.error(message);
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
	const start = useCallback((id: string) => mutate(id), [mutate]);
	return { running, start };
}
