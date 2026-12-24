import { Link } from "@tanstack/react-router";
import { ExternalLink } from "lucide-react";
import { Button } from "../../components/ui/button.tsx";
import {
	Sheet,
	SheetContent,
	SheetDescription,
	SheetHeader,
	SheetTitle,
} from "../../components/ui/sheet.tsx";
import { GenerationDetails } from "../generations/generation-details.tsx";

// Render it only while it should be shown.
export function GenerationDetailsSheet({
	generationId,
	onOpenChange,
}: {
	generationId: string;
	onOpenChange: (open: boolean) => void;
}) {
	return (
		<Sheet open onOpenChange={onOpenChange}>
			<SheetContent className="w-full sm:w-3/4 sm:max-w-2xl">
				<SheetHeader className="pb-0">
					<SheetTitle>Generation details</SheetTitle>
					<SheetDescription className="font-mono text-xs">
						{generationId}
					</SheetDescription>
					<Button asChild variant="outline" size="xs" className="self-start">
						<Link to="/generations/$generationId" params={{ generationId }}>
							<ExternalLink />
							Open in page
						</Link>
					</Button>
				</SheetHeader>
				<GenerationDetails
					generationId={generationId}
					className="flex-1 px-4 pb-4"
				/>
			</SheetContent>
		</Sheet>
	);
}
