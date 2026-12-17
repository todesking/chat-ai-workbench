import { NewChatComposer } from "../components/chat/new-chat-composer.tsx";
import { HOME_DRAFT_KEY } from "../lib/composer-draft.ts";

export function HomePage() {
	return (
		<div className="mx-auto flex min-h-full w-full max-w-3xl flex-col justify-center gap-6 p-6">
			<h1 className="text-center text-2xl font-semibold">New chat</h1>
			<NewChatComposer draftKey={HOME_DRAFT_KEY} />
		</div>
	);
}
