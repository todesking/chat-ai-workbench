import type { GenerationSettings, JsonObject, Preset } from "@caw/shared";
import { useQuery } from "@tanstack/react-query";
import {
	createContext,
	type ReactNode,
	Suspense,
	useContext,
	useMemo,
	useState,
} from "react";
import { presetsQuery } from "../../../api/queries.ts";
import { LazyGenerationSettingsDialog } from "../../settings/lazy.ts";
import { applyPatch } from "../../settings/settings-patch.ts";
import { LazyPresetDiffDialog } from "../lazy.ts";

type Diff = { preset: Preset; settings: GenerationSettings };

type Open = {
	edit: () => void;
	showDiff: (diff: Diff) => void;
};

const OpenContext = createContext<Open | null>(null);

export function useComposerSettingsDialogs(): Open {
	const open = useContext(OpenContext);
	if (open === null) throw new Error("No ComposerSettingsDialogs");
	return open;
}

type Settings = {
	// The effective settings at the generation position.
	base: GenerationSettings | undefined;
	// The unsent changes to them.
	patch: JsonObject;
	onPatchChange: (patch: JsonObject) => void;
};

function SettingsDialog({
	base,
	patch,
	onPatchChange,
	onOpenChange,
}: Settings & {
	base: GenerationSettings;
	onOpenChange: (open: boolean) => void;
}) {
	const presets = useQuery(presetsQuery);
	return (
		<LazyGenerationSettingsDialog
			title="Generation settings"
			description="Changes apply to the next message you send."
			submitLabel="Apply"
			initial={applyPatch(base, patch)}
			base={base}
			presets={presets.data}
			onSubmit={onPatchChange}
			failureTitle={null}
			onOpenChange={onOpenChange}
		/>
	);
}

// Has the dialogs that `ComposerSettings` opens, around the composer, so that
// they stay when the composer is made anew. They start over once the settings
// of another generation position have been loaded.
export function ComposerSettingsDialogs({
	base,
	patch,
	onPatchChange,
	children,
}: Settings & { children: ReactNode }) {
	const [editing, setEditing] = useState(false);
	// Taken when opened: the settings cannot change while the dialog is open.
	const [diff, setDiff] = useState<Diff | null>(null);
	const open = useMemo(
		(): Open => ({ edit: () => setEditing(true), showDiff: setDiff }),
		[],
	);
	return (
		<OpenContext value={open}>
			{children}
			{editing && base !== undefined && (
				<Suspense fallback={null}>
					<SettingsDialog
						base={base}
						patch={patch}
						onPatchChange={onPatchChange}
						onOpenChange={setEditing}
					/>
				</Suspense>
			)}
			{diff !== null && base !== undefined && (
				<Suspense fallback={null}>
					<LazyPresetDiffDialog
						preset={diff.preset}
						settings={diff.settings}
						onOpenChange={(open) => {
							if (!open) setDiff(null);
						}}
					/>
				</Suspense>
			)}
		</OpenContext>
	);
}
