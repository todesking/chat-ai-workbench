import { ListMinus } from "lucide-react";
import { Button } from "../../components/ui/button.tsx";
import { ExplainedNote } from "./explained-note.tsx";

// Tells that a reply was written without `count` old tool results.
export function ElidedToolResults({
	count,
	onShowDetails,
}: {
	count: number;
	onShowDetails: () => void;
}) {
	return (
		// The button's padding is outside, to line its icon up with the text.
		<div className="-ml-2 flex flex-wrap items-center">
			<ExplainedNote
				icon={ListMinus}
				label={`${count} older tool ${count === 1 ? "result" : "results"} left out`}
			>
				To save context, the model was sent a short text in place of old tool
				results when it wrote this reply. The results are still in the
				conversation.
			</ExplainedNote>
			<Button
				type="button"
				variant="link"
				size="xs"
				className="font-normal"
				onClick={onShowDetails}
			>
				Details
			</Button>
		</div>
	);
}
