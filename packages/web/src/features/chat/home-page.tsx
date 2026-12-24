import { HOME_DRAFT_KEY } from "./composer/composer-draft.ts";
import { NewChatComposer } from "./composer/new-chat-composer.tsx";

export function HomePage() {
	return (
		<div className="mx-auto flex min-h-full w-full max-w-3xl flex-col justify-center gap-6 p-6">
			<h1 className="text-center text-2xl font-semibold">New chat</h1>
			<NewChatComposer draftKey={HOME_DRAFT_KEY} />
		</div>
	);
}
