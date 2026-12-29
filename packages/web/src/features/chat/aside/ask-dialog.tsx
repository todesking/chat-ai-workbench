import type { JsonObject } from "@caw/shared";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { effectiveSettingsQuery } from "../../../api/queries.ts";
import type { SubmitKey } from "../../../api/types.ts";
import {
	DialogFrame,
	useDialogInput,
} from "../../../components/common/form-dialog.tsx";
import { SubmitError } from "../../../components/common/submit-error.tsx";
import { TextLink } from "../../../components/common/text-link.tsx";
import { toAnotherPage } from "../../../components/common/unsaved-changes.tsx";
import { useSubmit } from "../../../components/common/use-submit.ts";
import { useMounted } from "../../../lib/use-mounted.ts";
import {
	applicablePatch,
	isEmptyPatch,
} from "../../settings/settings-patch.ts";
import {
	asideComposerText,
	asideRootBody,
	generateRequest,
	leafAfterPost,
	type MessageInput,
} from "../chat-api.ts";
import { ComposerSettingsDialogs } from "../composer/composer-settings-dialogs.tsx";
import { takeFocus } from "../composer/take-focus.ts";
import { ThreadComposer } from "../composer/thread-composer.tsx";
import { useComposerInput } from "../composer/use-composer-input.ts";
import { usePostMessages } from "../use-post-messages.ts";
import type { NewAside } from "./use-aside.ts";

type Props = { newAside: NewAside; submitKey: SubmitKey };

function AskForm({
	newAside: { sourceId, quote, conversationId, queue, onCreated, onClose },
	submitKey,
}: Props) {
	const mounted = useMounted();
	const input = useComposerInput({ initialText: asideComposerText(quote) });
	const [settingsPatch, setSettingsPatch] = useState<JsonObject>({});
	const effective = useQuery(effectiveSettingsQuery(conversationId, sourceId));

	const post = usePostMessages(conversationId, queue, {
		// The dialog tells of errors.
		failureTitle: null,
		onPosted: (result) => {
			const leafId = leafAfterPost(result);
			if (leafId === undefined) return;
			if (mounted.current) {
				onCreated(leafId);
				return;
			}
			toast("Aside created", {
				action: (
					<TextLink className="text-xs font-medium">
						<Link
							to="/c/$conversationId"
							params={{ conversationId }}
							search={{ aside: leafId }}
						>
							Open
						</Link>
					</TextLink>
				),
			});
		},
	});
	const { submit, error } = useSubmit(
		(message: MessageInput) => {
			const patch = applicablePatch(effective.data?.settings, settingsPatch);
			return post.mutateAsync({
				body: asideRootBody(sourceId, quote, message, generateRequest(patch)),
			});
		},
		{ failureTitle: "Could not send the message", onClose },
	);
	const send = async (message: MessageInput) => {
		// Rejecting keeps the input.
		if (!(await submit(message))) throw new Error("Not sent");
	};

	useDialogInput({
		unsaved:
			!input.submitting && (input.changed || !isEmptyPatch(settingsPatch)),
		target: "the new aside",
		isLostBy: toAnotherPage,
		onDiscard: onClose,
	});

	return (
		<ComposerSettingsDialogs
			base={effective.data?.settings}
			patch={settingsPatch}
			onPatchChange={setSettingsPatch}
		>
			<div className="-mx-4 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 pt-1 pb-4">
				<ThreadComposer
					thread={{ effective, settingsPatch, setSettingsPatch, send }}
					submitKey={submitKey}
					autoFocus={takeFocus}
					input={input}
				/>
				<SubmitError error={error} />
			</div>
		</ComposerSettingsDialogs>
	);
}

// An open dialog writing the first message of a new aside, which creates it.
export function AskDialog(props: Props) {
	return (
		<DialogFrame
			title="New aside"
			description="Ask about this part of the reply, apart from the conversation."
			size="large"
			onOpenChange={props.newAside.onClose}
		>
			<AskForm {...props} />
		</DialogFrame>
	);
}
