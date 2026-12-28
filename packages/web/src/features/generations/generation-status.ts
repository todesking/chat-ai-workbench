import type {
	GenerationPurpose,
	GenerationStatus,
} from "../../api/generation-list.ts";

// How the statuses of generations are shown everywhere.
export const GENERATION_STATUS: Record<
	GenerationStatus,
	{ label: string; className: string }
> = {
	running: { label: "Running", className: "text-muted-foreground" },
	complete: { label: "Complete", className: "text-foreground" },
	error: { label: "Failed", className: "text-destructive" },
	aborted: { label: "Aborted", className: "text-warning" },
};

export const PURPOSE_LABELS: Record<GenerationPurpose, string> = {
	reply: "Reply",
	title: "Title",
};
