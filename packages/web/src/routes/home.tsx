import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useRef } from "react";
import { Composer } from "../components/chat/composer.tsx";
import {
	createConversation,
	seedConversation,
	sendUserMessage,
} from "../lib/chat-api.ts";
import {
	appSettingsQuery,
	DEFAULT_SUBMIT_KEY,
	queryKeys,
} from "../lib/queries.ts";

type CreatedConversation = Awaited<ReturnType<typeof createConversation>>;

export function HomePage() {
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const settings = useQuery(appSettingsQuery);
	const submitKey = settings.data?.ui.submitKey ?? DEFAULT_SUBMIT_KEY;
	// Reused when the conversation was created but sending the message failed.
	const created = useRef<CreatedConversation | null>(null);

	const start = useMutation({
		mutationFn: async (text: string) => {
			created.current ??= await createConversation();
			const conversation = created.current;
			const result = await sendUserMessage(conversation.id, null, text);
			return { conversation, result };
		},
		onSuccess: ({ conversation, result }) => {
			created.current = null;
			seedConversation(queryClient, conversation, result);
			void navigate({
				to: "/c/$conversationId",
				params: { conversationId: conversation.id },
			});
		},
		onSettled: () =>
			queryClient.invalidateQueries({ queryKey: queryKeys.conversationList }),
	});

	return (
		<div className="mx-auto flex min-h-full w-full max-w-3xl flex-col justify-center gap-6 p-6">
			<h1 className="text-center text-2xl font-semibold">New chat</h1>
			<Composer
				submitKey={submitKey}
				onSubmit={(text) => start.mutateAsync(text)}
				autoFocus
			/>
		</div>
	);
}
