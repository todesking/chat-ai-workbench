export async function writeClipboardText(text: string): Promise<void> {
	// Browsers leave `navigator.clipboard` out of insecure contexts, such as a
	// page opened over http at another host than localhost.
	if (navigator.clipboard !== undefined) {
		await navigator.clipboard.writeText(text);
		return;
	}
	copyWithCommand(text);
}

function copyWithCommand(text: string): void {
	const restore = saveFocusAndSelection();
	// Safari only copies when something is selected. The element cannot take the
	// focus, as the focus trap of a modal would take it back.
	const selected = document.createElement("span");
	selected.textContent = text;
	selected.ariaHidden = "true";
	Object.assign(selected.style, {
		position: "fixed",
		top: "0",
		left: "0",
		clipPath: "inset(50%)",
		whiteSpace: "pre",
		userSelect: "text",
		webkitUserSelect: "text",
	});
	const onCopy = (event: ClipboardEvent) => {
		if (event.clipboardData === null) return;
		event.clipboardData.setData("text/plain", text);
		event.preventDefault();
	};
	document.addEventListener("copy", onCopy, true);
	try {
		document.body.append(selected);
		document.getSelection()?.selectAllChildren(selected);
		if (!document.execCommand("copy")) {
			throw new Error("The browser refused to copy");
		}
	} finally {
		document.removeEventListener("copy", onCopy, true);
		selected.remove();
		restore();
	}
}

function saveFocusAndSelection(): () => void {
	const focused = document.activeElement;
	// The selection in a text field is not part of the document's.
	const field =
		focused instanceof HTMLTextAreaElement ||
		focused instanceof HTMLInputElement
			? focused
			: undefined;
	const fieldStart = field?.selectionStart ?? null;
	const fieldEnd = field?.selectionEnd ?? null;
	const fieldDirection = field?.selectionDirection ?? undefined;
	const selection = document.getSelection();
	const { anchorNode, anchorOffset, focusNode, focusOffset } = selection ?? {};
	return () => {
		if (focused instanceof HTMLElement && document.activeElement !== focused) {
			focused.focus({ preventScroll: true });
		}
		if (field !== undefined && fieldStart !== null) {
			field.setSelectionRange(fieldStart, fieldEnd, fieldDirection);
		} else if (anchorNode && focusNode) {
			selection?.setBaseAndExtent(
				anchorNode,
				anchorOffset ?? 0,
				focusNode,
				focusOffset ?? 0,
			);
		} else {
			selection?.removeAllRanges();
		}
	};
}
