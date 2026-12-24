import type { GenerationSettings, Preset } from "@caw/shared";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "../../../components/ui/dialog.tsx";
import { PresetDiff } from "../../generations/diff-view.tsx";

const COMPOSER_TARGET = { label: "Next message", name: "the next message" };

// An open dialog with the differences of the composer's settings from their
// preset; render it only while it should be shown.
export function PresetDiffDialog({
	preset,
	settings,
	onOpenChange,
}: {
	preset: Preset;
	settings: GenerationSettings;
	onOpenChange: (open: boolean) => void;
}) {
	return (
		<Dialog open onOpenChange={onOpenChange}>
			<DialogContent className="flex max-h-11/12 flex-col sm:max-w-2xl">
				<DialogHeader>
					<DialogTitle>{`Changes from preset "${preset.name}"`}</DialogTitle>
					<DialogDescription>
						The settings the next message is sent with, compared with the
						preset.
					</DialogDescription>
				</DialogHeader>
				<div className="-mx-4 min-h-0 flex-1 overflow-y-auto px-4 py-1">
					<PresetDiff
						preset={preset}
						settings={settings}
						target={COMPOSER_TARGET}
					/>
				</div>
			</DialogContent>
		</Dialog>
	);
}
