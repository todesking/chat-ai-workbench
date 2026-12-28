import type { JsonObject } from "@caw/shared";
import { useQuery } from "@tanstack/react-query";
import { Suspense } from "react";
import { errorMessage } from "../../api/client.ts";
import { generationQuery, presetsQuery } from "../../api/queries.ts";
import { LazyGenerationSettingsDialog } from "../settings/lazy.ts";
import { REGENERATE_FAILURE_TITLE } from "./use-thread.ts";

// "Regenerate with changes": the editor starts from the settings snapshot of
// the reply's generation, which the changes are relative to.
export function RegenerateDialog({
	target,
	onSubmit,
	onClose,
}: {
	target: { generationId: string };
	onSubmit: (patch: JsonObject) => Promise<unknown>;
	onClose: () => void;
}) {
	const snapshot = useQuery(generationQuery(target.generationId));
	const presets = useQuery(presetsQuery);

	return (
		<Suspense fallback={null}>
			<LazyGenerationSettingsDialog
				title="Regenerate with changes"
				description="Starts from the settings of this reply. The new reply is added next to it, and replies that follow it keep the new settings."
				submitLabel="Regenerate"
				initial={snapshot.data?.settings}
				base={snapshot.data?.settings}
				presets={presets.data}
				error={
					snapshot.error === null
						? null
						: `Could not load the settings: ${errorMessage(snapshot.error)}`
				}
				onSubmit={onSubmit}
				failureTitle={REGENERATE_FAILURE_TITLE}
				onOpenChange={(open) => {
					if (!open) onClose();
				}}
			/>
		</Suspense>
	);
}
