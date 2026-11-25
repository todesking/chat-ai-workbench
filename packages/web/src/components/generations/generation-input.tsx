import { useQuery } from "@tanstack/react-query";
import { errorMessage } from "../../lib/api.ts";
import type { Message } from "../../lib/api-types.ts";
import { messageText } from "../../lib/message-text.ts";
import { generationInputQuery } from "../../lib/queries.ts";
import { ContentItem, PlainText } from "./content-item.tsx";
import { Status } from "./json-view.tsx";

const ROLE_LABELS: Record<Message["role"], string> = {
	user: "User",
	assistant: "Assistant",
};

function Attachments({ message }: { message: Message }) {
	const files = message.content.flatMap((part) =>
		part.type === "file" ? [part.filename ?? part.mediaType] : [],
	);
	return files.map((name, index) => (
		// Parts never change order.
		// biome-ignore lint/suspicious/noArrayIndexKey: see above
		<p key={index} className="text-xs text-muted-foreground">
			Attachment: {name}
		</p>
	));
}

// The system prompt and messages that the generation was given, as plain text.
export function GenerationInput({
	generationId,
	purpose,
}: {
	generationId: string;
	purpose: string;
}) {
	const input = useQuery(generationInputQuery(generationId));
	if (input.isPending) return <Status>Loading...</Status>;
	if (input.isError) {
		return (
			<Status>{`Failed to load the input: ${errorMessage(input.error)}`}</Status>
		);
	}
	const { system, messages, missingMessageIds } = input.data;
	return (
		<div className="flex flex-col gap-3">
			{purpose === "title" && (
				<Status>
					The instruction asking for a title is not a stored message, so it is
					not listed here. See the request body in Raw data for what was sent.
				</Status>
			)}
			{missingMessageIds.length > 0 && (
				<Status>
					{missingMessageIds.length === 1
						? "1 input message no longer exists."
						: `${missingMessageIds.length} input messages no longer exist.`}
				</Status>
			)}
			<ol aria-label="Input" className="flex flex-col gap-2">
				{system !== null && (
					<ContentItem heading="System">
						<PlainText text={system} />
					</ContentItem>
				)}
				{messages.map((message) => (
					<ContentItem key={message.id} heading={ROLE_LABELS[message.role]}>
						<PlainText text={messageText(message.content)} />
						<Attachments message={message} />
					</ContentItem>
				))}
			</ol>
		</div>
	);
}
