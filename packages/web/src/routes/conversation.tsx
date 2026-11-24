import { Page, Placeholder } from "../components/layout/page.tsx";

export function ConversationPage({
	conversationId,
	messageId,
}: {
	conversationId: string;
	messageId: string | undefined;
}) {
	return (
		<Page title="Conversation">
			<Placeholder>
				Conversation {conversationId}
				{messageId === undefined ? "" : ` (message ${messageId})`}
			</Placeholder>
		</Page>
	);
}
