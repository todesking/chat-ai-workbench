import { ConversationRoute as ChatConversationRoute } from "../features/chat/conversation-page.tsx";
import { ConversationMenu } from "../features/conversations/conversation-menu.tsx";

// Puts the menu into the page here, as `chat` must not import `conversations`.
export function ConversationRoute() {
	return <ChatConversationRoute menu={ConversationMenu} />;
}
