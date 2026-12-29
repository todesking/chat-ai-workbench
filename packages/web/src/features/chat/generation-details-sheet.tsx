import { Link } from "@tanstack/react-router";
import { ArrowLeft, ExternalLink } from "lucide-react";
import { type ComponentProps, useEffect, useRef } from "react";
import { Button } from "../../components/ui/button.tsx";
import {
	Sheet,
	SheetContent,
	SheetDescription,
	SheetHeader,
	SheetTitle,
} from "../../components/ui/sheet.tsx";
import { GenerationDetails } from "../generations/generation-details.tsx";

// The frame of the sheets about generations. Render it only while it should be
// shown.
export function GenerationSheet({
	onClose,
	...content
}: { onClose: () => void } & Pick<
	ComponentProps<typeof SheetContent>,
	"children" | "onClick"
>) {
	return (
		<Sheet
			open
			onOpenChange={(open) => {
				if (!open) onClose();
			}}
		>
			<SheetContent className="w-full sm:w-3/4 sm:max-w-2xl" {...content} />
		</Sheet>
	);
}

// What a sheet shows for one generation.
export function GenerationSheetDetails({
	generationId,
	onBack,
}: {
	generationId: string;
	// Goes back to the list the generation was opened from.
	onBack?: () => void;
}) {
	const back = useRef<HTMLButtonElement>(null);
	// What had the focus on the list is hidden.
	useEffect(() => back.current?.focus(), []);
	return (
		<>
			<SheetHeader className="pb-0">
				<SheetTitle>Generation details</SheetTitle>
				<SheetDescription className="font-mono text-xs">
					{generationId}
				</SheetDescription>
				<div className="flex flex-wrap gap-2">
					{onBack !== undefined && (
						<Button ref={back} variant="outline" size="xs" onClick={onBack}>
							<ArrowLeft />
							Back to the list
						</Button>
					)}
					<Button asChild variant="outline" size="xs">
						<Link to="/generations/$generationId" params={{ generationId }}>
							<ExternalLink />
							Open in page
						</Link>
					</Button>
				</div>
			</SheetHeader>
			<GenerationDetails
				generationId={generationId}
				className="flex-1 px-4 pb-4"
			/>
		</>
	);
}

export function GenerationDetailsSheet({
	generationId,
	onClose,
}: {
	generationId: string;
	onClose: () => void;
}) {
	return (
		<GenerationSheet onClose={onClose}>
			<GenerationSheetDetails generationId={generationId} />
		</GenerationSheet>
	);
}
