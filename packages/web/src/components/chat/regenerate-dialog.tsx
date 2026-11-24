import { useQuery } from "@tanstack/react-query";
import { Suspense } from "react";
import { errorMessage } from "../../lib/api.ts";
import type { GenerateRequest } from "../../lib/chat-api.ts";
import {
	effectiveSettingsQuery,
	generationQuery,
	presetsQuery,
} from "../../lib/queries.ts";
import { generateRequest } from "../../lib/settings-form.ts";
import { LazyGenerationSettingsDialog } from "../settings/lazy.ts";

// "Regenerate with changes": the editor starts from the reply's generation
// snapshot, and the changes are sent relative to the effective settings at
// the parent user message, which the server applies them to.
export function RegenerateDialog({
	conversationId,
	target,
	onSubmit,
	onClose,
}: {
	conversationId: string;
	target: { parentId: string; generationId: string };
	onSubmit: (generate: GenerateRequest) => Promise<unknown>;
	onClose: () => void;
}) {
	const snapshot = useQuery(generationQuery(target.generationId));
	const base = useQuery(
		effectiveSettingsQuery(conversationId, target.parentId),
	);
	const presets = useQuery(presetsQuery);
	const failed = snapshot.error ?? base.error;

	return (
		<Suspense fallback={null}>
			<LazyGenerationSettingsDialog
				title="Regenerate with changes"
				description="Starts from the settings of this reply. The new reply is added next to it, and replies that follow it keep the new settings."
				submitLabel="Regenerate"
				initial={snapshot.data?.settings}
				base={base.data?.settings}
				presets={presets.data}
				error={
					failed === null
						? null
						: `Failed to load the settings: ${errorMessage(failed)}`
				}
				onSubmit={(patch) => onSubmit(generateRequest(patch))}
				onOpenChange={(open) => {
					if (!open) onClose();
				}}
			/>
		</Suspense>
	);
}
