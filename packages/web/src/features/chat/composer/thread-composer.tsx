import { errorMessage } from "../../../api/client.ts";
import type { SubmitKey } from "../../../api/types.ts";
import type { Thread } from "../use-thread.ts";
import { Composer, type ComposerInputProps } from "./composer.tsx";
import { ComposerSettings } from "./composer-settings.tsx";

// The composer of a thread with the settings the next message is generated
// with.
export function ThreadComposer({
	thread,
	submitKey,
	autoFocus,
	...input
}: {
	thread: Thread;
	submitKey: SubmitKey;
	autoFocus?: boolean;
} & ComposerInputProps) {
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
			{...input}
		/>
	);
}
