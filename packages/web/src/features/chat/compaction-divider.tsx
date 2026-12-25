import { FoldVertical } from "lucide-react";
import { ExplainedNote } from "./explained-note.tsx";

// Where the provider replaced the history before it with a summary.
export function CompactionDivider() {
	return (
		<div className="flex items-center gap-2">
			<span aria-hidden="true" className="h-px flex-1 bg-border" />
			<ExplainedNote icon={FoldVertical} label="Earlier history compacted">
				From here on, this provider is sent a summary in place of everything
				before this point. The summary is encrypted and cannot be read.
			</ExplainedNote>
			<span aria-hidden="true" className="h-px flex-1 bg-border" />
		</div>
	);
}
