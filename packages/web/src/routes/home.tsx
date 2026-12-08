import { type JsonObject, presetToSettings } from "@caw/core/settings";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { Composer } from "../components/chat/composer.tsx";
import { ComposerSettings } from "../components/chat/composer-settings.tsx";
import { errorMessage } from "../lib/api.ts";
import {
	createConversation,
	seedConversation,
	sendUserMessage,
} from "../lib/chat-api.ts";
import { HOME_DRAFT_KEY } from "../lib/composer-draft.ts";
import {
	appSettingsQuery,
	DEFAULT_SUBMIT_KEY,
	presetsQuery,
	queryKeys,
} from "../lib/queries.ts";
import { generateRequest } from "../lib/settings-form.ts";

type CreatedConversation = Awaited<ReturnType<typeof createConversation>>;

export function HomePage() {
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const settings = useQuery(appSettingsQuery);
	const submitKey = settings.data?.ui.submitKey ?? DEFAULT_SUBMIT_KEY;
	// Reused when the conversation was created but sending the message failed.
	const created = useRef<CreatedConversation | null>(null);
	const [settingsPatch, setSettingsPatch] = useState<JsonObject>({});

	// A new conversation starts from the default preset.
	const presets = useQuery(presetsQuery);
	const defaultPresetId = settings.data?.defaultPresetId ?? null;
	const defaultPreset = presets.data?.find((p) => p.id === defaultPresetId);
	const base =
		defaultPreset === undefined ? undefined : presetToSettings(defaultPreset);
	const loadError = settings.error ?? presets.error;
	let settingsError: string | null = null;
	if (loadError !== null) settingsError = errorMessage(loadError);
	else if (defaultPresetId === null) settingsError = "No default preset is set";
	else if (presets.data !== undefined && defaultPreset === undefined) {
		settingsError = "The default preset does not exist";
	}

	const start = useMutation({
		mutationFn: async (text: string) => {
			created.current ??= await createConversation();
			const conversation = created.current;
			const result = await sendUserMessage(
				conversation.id,
				null,
				text,
				generateRequest(settingsPatch),
			);
			return { conversation, result };
		},
		onSuccess: ({ conversation, result }) => {
			created.current = null;
			setSettingsPatch({});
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
				draftKey={HOME_DRAFT_KEY}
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
		</div>
	);
}
