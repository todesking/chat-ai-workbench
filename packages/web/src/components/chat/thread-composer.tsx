import { errorMessage } from "../../lib/api.ts";
import type { SubmitKey } from "../../lib/api-types.ts";
import { Composer } from "./composer.tsx";
import { ComposerSettings } from "./composer-settings.tsx";
import type { Thread } from "./use-conversation-chat.ts";

// The composer of a thread with the settings the next message is generated
// with.
export function ThreadComposer({
	thread,
	submitKey,
	autoFocus,
	initialText,
	draftKey,
}: {
	thread: Thread;
	submitKey: SubmitKey;
	autoFocus?: boolean;
	initialText?: string;
	draftKey?: string;
}) {
	const { effective } = thread;
	return (
		<Composer
			submitKey={submitKey}
			onSubmit={thread.send}
			toolbar={
				<ComposerSettings
					base={effective.data?.settings}
					loading={effective.isPending}
					error={
						effective.error === null ? null : errorMessage(effective.error)
					}
					patch={thread.settingsPatch}
					onPatchChange={thread.setSettingsPatch}
				/>
			}
			generating={thread.generatingId !== null}
			stopping={thread.stopping}
			onStop={thread.stop}
			autoFocus={autoFocus}
			initialText={initialText}
			draftKey={draftKey}
		/>
	);
}
