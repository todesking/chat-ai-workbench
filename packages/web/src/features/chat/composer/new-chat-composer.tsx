import { DEFAULT_SUBMIT_KEY, presetToSettings } from "@caw/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { useRef } from "react";
import { invalidateChanged } from "../../../api/changed-queries.ts";
import { errorMessage, toApiError } from "../../../api/client.ts";
import { appSettingsQuery, presetsQuery } from "../../../api/queries.ts";
import { useAppMutation } from "../../../api/use-app-mutation.ts";
import { useMounted } from "../../../lib/use-mounted.ts";
import { applicablePatch } from "../../settings/settings-patch.ts";
import {
	createConversation,
	fetchConversation,
	generateRequest,
	type MessageInput,
	seedConversation,
	sendUserMessage,
} from "../chat-api.ts";
import { navigateAsSent } from "../use-opening-reply.ts";
import { Composer } from "./composer.tsx";
import { ComposerSettings } from "./composer-settings.tsx";
import { ComposerSettingsDialogs } from "./composer-settings-dialogs.tsx";
import { takeFocusOnOpening } from "./take-focus.ts";
import { useDraftSettings } from "./use-draft-settings.ts";

type CreatedConversation = Awaited<ReturnType<typeof createConversation>>;

// Whether a message can still be sent to the conversation: not once it is in
// the trash, where the server takes posts but no list shows them, or gone.
async function isUsable(conversationId: string): Promise<boolean> {
	try {
		const { deletedAt } = await fetchConversation(conversationId);
		return deletedAt === null;
	} catch (error) {
		if (toApiError(error).status === 404) return false;
		throw error;
	}
}

// Starts a conversation with its first message, in a project when
// `project` is given. The composer's settings start from the project's
// preset, or else the default preset, as the server's do.
export function NewChatComposer({
	project,
	draftKey,
}: {
	project?: { id: string; presetId: string | null };
	draftKey: string;
}) {
	const queryClient = useQueryClient();
	const router = useRouter();
	const navigate = useNavigate();
	const mounted = useMounted();
	const settings = useQuery(appSettingsQuery);
	const submitKey = settings.data?.ui.submitKey ?? DEFAULT_SUBMIT_KEY;
	// Reused when the conversation was created but sending the message failed.
	const created = useRef<CreatedConversation | null>(null);
	const [settingsPatch, setSettingsPatch] = useDraftSettings(draftKey);
	const projectId = project?.id;

	const presets = useQuery(presetsQuery);
	const projectPresetId = project?.presetId ?? null;
	const presetId = projectPresetId ?? settings.data?.defaultPresetId ?? null;
	const preset = presets.data?.find((p) => p.id === presetId);
	const base = preset === undefined ? undefined : presetToSettings(preset);
	const loadError = settings.error ?? presets.error;
	let settingsError: string | null = null;
	if (loadError !== null) settingsError = errorMessage(loadError);
	else if (presetId === null) settingsError = "No default preset is set";
	else if (presets.data !== undefined && preset === undefined) {
		settingsError =
			projectPresetId === null
				? "The default preset does not exist"
				: "The project's preset does not exist";
	}

	const start = useAppMutation({
		failureTitle: () => "Could not send the message",
		mutationFn: async (input: MessageInput) => {
			let conversation = created.current;
			if (conversation === null || !(await isUsable(conversation.id))) {
				conversation = await createConversation(projectId);
				created.current = conversation;
			}
			const result = await sendUserMessage(
				conversation.id,
				null,
				input,
				generateRequest(applicablePatch(base, settingsPatch)),
			);
			return { conversation, result };
		},
		onSuccess: ({ conversation, result }) => {
			created.current = null;
			setSettingsPatch({});
			seedConversation(queryClient, conversation, result);
			// The user has gone to another page while it was being sent.
			if (!mounted.current) return;
			navigateAsSent(router, () => {
				void navigate({
					to: "/c/$conversationId",
					params: { conversationId: conversation.id },
				});
			});
		},
		onSettled: (sent) => {
			const id = sent?.conversation.id ?? created.current?.id;
			if (id === undefined) return;
			void invalidateChanged(queryClient, {
				type: "conversation",
				id,
				detail: true,
			});
		},
	});

	return (
		<ComposerSettingsDialogs
			base={base}
			patch={settingsPatch}
			onPatchChange={setSettingsPatch}
		>
			<Composer
				submitKey={submitKey}
				onSubmit={(input) => start.mutateAsync(input)}
				autoFocus={takeFocusOnOpening}
				draftKey={draftKey}
				toolbar={
					<ComposerSettings
						base={base}
						loading={settings.isPending || presets.isPending}
						error={settingsError}
						patch={settingsPatch}
						onPatchChange={setSettingsPatch}
					/>
				}
			/>
		</ComposerSettingsDialogs>
	);
}
