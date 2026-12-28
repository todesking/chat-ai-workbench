import type { FilePart } from "@caw/shared";
import { deepEqual } from "@tanstack/react-router";
import {
	type ClipboardEvent,
	type DragEvent,
	useCallback,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { errorMessage } from "../../../api/client.ts";
import { errorToast } from "../../../lib/error-toast.ts";
import { blobExists, uploadBlob } from "../chat-api.ts";

export type PendingAttachment = {
	key: string;
	name: string;
	mediaType: string;
} & (
	| { status: "uploading" }
	// `restored`: from a draft, and the server may have deleted it meanwhile.
	| { status: "ready"; part: FilePart; restored: boolean }
);

const PASTED_NAME = "pasted";

function readyItem(
	key: string,
	part: FilePart,
	restored = false,
): PendingAttachment {
	return {
		key,
		name: part.filename ?? part.mediaType,
		mediaType: part.mediaType,
		status: "ready",
		part,
		restored,
	};
}

export function readyParts(items: readonly PendingAttachment[]): FilePart[] {
	return items.flatMap((item) => (item.status === "ready" ? [item.part] : []));
}

// Whether the files are still `parts`, all of them uploaded.
export function isUnchanged(
	items: readonly PendingAttachment[],
	parts: readonly FilePart[],
): boolean {
	return (
		items.length === parts.length &&
		items.every(
			(item, i) => item.status === "ready" && deepEqual(item.part, parts[i]),
		)
	);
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
// toast naming the file, and so is a file `restored` from a draft that the
// server no longer has.
export function useAttachments(
	initial: readonly FilePart[] = [],
	restored = false,
) {
	const counter = useRef(0);
	const nextKey = () => `attachment-${counter.current++}`;
	const readyItems = (parts: readonly FilePart[], restored: boolean) =>
		parts.map((part) => readyItem(nextKey(), part, restored));
	const [items, setItems] = useState(() => readyItems(initial, restored));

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
					errorToast(`Could not attach "${file.name}"`, errorMessage(error));
				},
			);
		}
	}, []);

	const remove = useCallback((key: string) => {
		setItems((current) => current.filter((item) => item.key !== key));
	}, []);

	const shown = useRef(items);
	useLayoutEffect(() => {
		shown.current = items;
		return () => {
			shown.current = [];
		};
	}, [items]);
	const checked = useRef(new Set<string>());
	useEffect(() => {
		for (const item of items) {
			const { key, name } = item;
			if (item.status === "uploading" || !item.restored) continue;
			if (checked.current.has(key)) continue;
			checked.current.add(key);
			blobExists(item.part.blobHash).then(
				(exists) => {
					if (exists || !shown.current.some((item) => item.key === key)) return;
					remove(key);
					errorToast(
						`Could not restore the attachment "${name}"`,
						"The server no longer has the file.",
					);
				},
				() => {
					// Kept: sending it tells whether the server has it.
				},
			);
		}
	}, [items, remove]);

	// Starts over with `parts`, dropping what is still being uploaded.
	const reset = (parts: readonly FilePart[] = [], restored = false) =>
		setItems(readyItems(parts, restored));

	return {
		items,
		parts: readyParts(items),
		uploading: items.some((item) => item.status === "uploading"),
		add,
		remove,
		reset,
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
