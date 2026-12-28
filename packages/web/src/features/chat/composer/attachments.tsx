import { ATTACHMENT_IMAGE_MEDIA_TYPES, type FilePart } from "@caw/shared";
import { FileText, LoaderCircle, Paperclip, X } from "lucide-react";
import { useRef } from "react";
import { blobUrl } from "../../../api/blob-url.ts";
import { IconTooltip } from "../../../components/common/icon-tooltip.tsx";
import { Button } from "../../../components/ui/button.tsx";
import { Input } from "../../../components/ui/input.tsx";
import type { Attachments } from "./use-attachments.ts";

const ACCEPT = [
	...ATTACHMENT_IMAGE_MEDIA_TYPES,
	"application/pdf",
	"text/*",
	"application/json",
	".md",
	".markdown",
	".txt",
	".csv",
	".json",
].join(",");

export function isImageMediaType(mediaType: string): boolean {
	return mediaType.startsWith("image/");
}

// Chooses files to attach.
export function AttachButton({
	onAdd,
	disabled = false,
}: {
	onAdd: (files: File[]) => void;
	disabled?: boolean;
}) {
	const input = useRef<HTMLInputElement>(null);
	return (
		<>
			<Input
				ref={input}
				type="file"
				multiple
				accept={ACCEPT}
				aria-label="Files to attach"
				className="hidden"
				onChange={(event) => {
					const files = [...(event.target.files ?? [])];
					// Lets the same file be chosen again.
					event.target.value = "";
					if (files.length > 0) onAdd(files);
				}}
			/>
			<IconTooltip label="Attach files">
				<Button
					type="button"
					variant="ghost"
					size="icon"
					aria-label="Attach files"
					disabled={disabled}
					onClick={() => input.current?.click()}
				>
					<Paperclip />
				</Button>
			</IconTooltip>
		</>
	);
}

// The files of a message being written, each with a button removing it.
export function PendingAttachmentList({
	attachments,
}: {
	attachments: Attachments;
}) {
	if (attachments.items.length === 0) return null;
	return (
		<ul aria-label="Attachments to send" className="flex flex-wrap gap-2">
			{attachments.items.map((item) => (
				<li
					key={item.key}
					className="flex max-w-60 items-center gap-2 rounded-md border border-border bg-muted p-1 text-xs"
					aria-busy={item.status === "uploading"}
				>
					{item.status === "uploading" ? (
						<LoaderCircle
							className="size-8 shrink-0 animate-spin p-2 text-muted-foreground"
							aria-label="Uploading"
						/>
					) : isImageMediaType(item.mediaType) ? (
						<img
							src={blobUrl(item.part.blobHash)}
							alt=""
							className="size-8 shrink-0 rounded-sm object-cover"
						/>
					) : (
						<FileText className="size-8 shrink-0 p-2 text-muted-foreground" />
					)}
					<span className="min-w-0 truncate" title={item.name}>
						{item.name}
					</span>
					<Button
						type="button"
						variant="ghost"
						size="icon-xs"
						aria-label={`Remove ${item.name}`}
						onClick={() => attachments.remove(item.key)}
					>
						<X />
					</Button>
				</li>
			))}
		</ul>
	);
}

// An attached file of a sent message: an image's thumbnail, else its name;
// either opens the file in a new tab.
export function MessageAttachment({ part }: { part: FilePart }) {
	const name = part.filename ?? part.mediaType;
	const href = blobUrl(part.blobHash);
	if (isImageMediaType(part.mediaType)) {
		return (
			<a
				href={href}
				target="_blank"
				rel="noreferrer"
				className="block w-fit"
				title={name}
			>
				<img
					src={href}
					alt={name}
					className="max-h-48 max-w-full rounded-md border border-border object-contain"
				/>
			</a>
		);
	}
	return (
		<a
			href={href}
			target="_blank"
			rel="noreferrer"
			className="flex w-fit max-w-full items-center gap-1.5 rounded-md border border-border bg-muted px-2 py-1 text-xs hover:bg-accent"
			title={name}
		>
			<FileText className="size-4 shrink-0 text-muted-foreground" />
			<span className="truncate">{name}</span>
		</a>
	);
}
