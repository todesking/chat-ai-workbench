import type { FilePart } from "@caw/core/shared";
import {
	type ClipboardEvent,
	type DragEvent,
	useCallback,
	useRef,
	useState,
} from "react";
import { toast } from "sonner";
import { errorMessage } from "../../lib/api.ts";
import { uploadBlob } from "../../lib/chat-api.ts";

export type PendingAttachment = {
	key: string;
	name: string;
	mediaType: string;
} & ({ status: "uploading" } | { status: "ready"; part: FilePart });

const PASTED_NAME = "pasted";

function readyItem(key: string, part: FilePart): PendingAttachment {
	return {
		key,
		name: part.filename ?? part.mediaType,
		mediaType: part.mediaType,
		status: "ready",
		part,
	};
}

// A file without a name (pasted from some apps) is sent with one.
function named(file: File): File {
	if (file.name !== "") return file;
	const extension = file.type.split("/")[1]?.split(/[+;]/)[0];
	return new File(
		[file],
		extension === undefined ? PASTED_NAME : `${PASTED_NAME}.${extension}`,
		{ type: file.type },
	);
}

// The files of a message being written: uploaded as soon as they are added,
// and given as `file` parts once uploaded. A failed upload is dropped with a
// toast naming the file.
export function useAttachments(initial: readonly FilePart[] = []) {
	const counter = useRef(0);
	const nextKey = () => `attachment-${counter.current++}`;
	const [items, setItems] = useState<PendingAttachment[]>(() =>
		initial.map((part) => readyItem(nextKey(), part)),
	);

	const add = useCallback((files: readonly File[]) => {
		for (const original of files) {
			const file = named(original);
			const key = `attachment-${counter.current++}`;
			setItems((current) => [
				...current,
				{ key, name: file.name, mediaType: file.type, status: "uploading" },
			]);
			uploadBlob(file).then(
				(uploaded) => {
					const part: FilePart = {
						type: "file",
						blobHash: uploaded.hash,
						mediaType: uploaded.mediaType,
						...(uploaded.filename === null
							? {}
							: { filename: uploaded.filename }),
					};
					// Left out when removed meanwhile.
					setItems((current) =>
						current.map((item) =>
							item.key === key ? readyItem(key, part) : item,
						),
					);
				},
				(error: unknown) => {
					setItems((current) => current.filter((item) => item.key !== key));
					toast.error(`Could not attach "${file.name}"`, {
						description: errorMessage(error),
					});
				},
			);
		}
	}, []);

	const remove = useCallback((key: string) => {
		setItems((current) => current.filter((item) => item.key !== key));
	}, []);

	const clear = useCallback(() => setItems([]), []);

	const parts = items.flatMap((item) =>
		item.status === "ready" ? [item.part] : [],
	);
	return {
		items,
		parts,
		uploading: items.some((item) => item.status === "uploading"),
		add,
		remove,
		clear,
	};
}

export type Attachments = ReturnType<typeof useAttachments>;

// The files of a paste that holds no text (an image copied alone), or none.
export function pastedFiles(event: ClipboardEvent): File[] {
	const files = [...(event.clipboardData.files ?? [])];
	if (files.length === 0) return [];
	return event.clipboardData.getData("text/plain") === "" ? files : [];
}

function hasFiles(event: DragEvent): boolean {
	return [...(event.dataTransfer?.types ?? [])].includes("Files");
}

// Drag and drop handlers attaching the dropped files; `dragging` is true
// while files are dragged over the element.
export function useFileDrop(add: (files: File[]) => void, disabled = false) {
	const [dragging, setDragging] = useState(false);
	const depth = useRef(0);
	const leaveAll = () => {
		depth.current = 0;
		setDragging(false);
	};
	return {
		dragging,
		handlers: {
			onDragEnter: (event: DragEvent) => {
				if (disabled || !hasFiles(event)) return;
				event.preventDefault();
				depth.current += 1;
				setDragging(true);
			},
			onDragOver: (event: DragEvent) => {
				if (disabled || !hasFiles(event)) return;
				event.preventDefault();
				event.dataTransfer.dropEffect = "copy";
			},
			onDragLeave: (event: DragEvent) => {
				if (!hasFiles(event)) return;
				depth.current -= 1;
				if (depth.current <= 0) leaveAll();
			},
			onDrop: (event: DragEvent) => {
				if (!hasFiles(event)) return;
				event.preventDefault();
				leaveAll();
				if (disabled) return;
				const files = [...event.dataTransfer.files];
				if (files.length > 0) add(files);
			},
		},
	};
}
