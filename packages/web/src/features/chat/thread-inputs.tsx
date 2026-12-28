import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useState,
} from "react";
import { useUnsavedChanges } from "../../components/common/unsaved-changes.tsx";
import type { RegenerateChangesTarget } from "./chat-api.ts";
import { ComposerSettingsDialogs } from "./composer/composer-settings-dialogs.tsx";
import {
	type ComposerInput,
	useComposerInput,
} from "./composer/use-composer-input.ts";
import { messageFiles, messageText } from "./message-text.ts";
import { RegenerateDialog } from "./regenerate-dialog.tsx";
import type { Thread } from "./use-thread.ts";

const EditInputContext = createContext<ComposerInput | null>(null);

// The input of the message being edited in the thread. It changes with every
// key, so read it in the editor alone, not where the messages are rendered.
export function useEditInput(): ComposerInput {
	const input = useContext(EditInputContext);
	if (input === null) throw new Error("No ThreadInputs");
	return input;
}

function EditInputProvider({
	thread: { editing, editLoss, stopEdit },
	children,
}: {
	thread: Thread;
	children: ReactNode;
}) {
	const content = editing?.message.content;
	const input = useComposerInput({
		session: editing,
		initialText: content && messageText(content),
		initialFiles: content && messageFiles(content),
	});
	useUnsavedChanges(
		{
			// What is being sent is not lost with the editor.
			unsaved: editing !== null && input.changed && !input.submitting,
			target: editLoss.target,
			onDiscard: stopEdit,
			isLostBy: editLoss.isLostBy,
		},
		editLoss.changes,
	);
	return <EditInputContext value={input}>{children}</EditInputContext>;
}

type OpenRegenerate = (target: RegenerateChangesTarget) => void;

const RegenerateContext = createContext<OpenRegenerate | null>(null);

// Opens the dialog for "Regenerate with changes".
export function useRegenerateDialog(): OpenRegenerate {
	const open = useContext(RegenerateContext);
	if (open === null) throw new Error("No ThreadInputs");
	return open;
}

function RegenerateDialogProvider({
	thread,
	children,
}: {
	thread: Thread;
	children: ReactNode;
}) {
	const [target, setTarget] = useState<RegenerateChangesTarget | null>(null);
	const open = useCallback<OpenRegenerate>((target) => setTarget(target), []);
	return (
		<RegenerateContext value={open}>
			{children}
			{target !== null && (
				<RegenerateDialog
					target={target}
					onSubmit={(patch) => thread.regenerateWithChanges(target, patch)}
					onClose={() => setTarget(null)}
				/>
			)}
		</RegenerateContext>
	);
}

// Has the input of a thread's messages and composer that must stay when they are
// made anew, as in the frame of the aside: the message being edited, and the
// dialogs. The unsent message is apart, in `AsideInputProvider`.
export function ThreadInputs({
	thread,
	children,
}: {
	thread: Thread;
	children: ReactNode;
}) {
	return (
		<EditInputProvider thread={thread}>
			<RegenerateDialogProvider thread={thread}>
				<ComposerSettingsDialogs
					base={thread.effective.data?.settings}
					patch={thread.settingsPatch}
					onPatchChange={thread.setSettingsPatch}
				>
					{children}
				</ComposerSettingsDialogs>
			</RegenerateDialogProvider>
		</EditInputProvider>
	);
}
