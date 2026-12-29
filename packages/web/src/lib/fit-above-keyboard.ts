// How long a soft keyboard may take to close after the focus left a text field.
const CLOSING_MS = 1_000;

function focusedField(): HTMLElement | null {
	const { activeElement } = document;
	return activeElement instanceof HTMLElement &&
		activeElement.matches("input, textarea")
		? activeElement
		: null;
}

function reveal(field: HTMLElement, height: number): void {
	const form = field.closest("form");
	const shown = form !== null && form.offsetHeight <= height ? form : field;
	shown.scrollIntoView({ block: "nearest" });
}

// Keeps `box`, which fills the window, within what a soft keyboard leaves
// visible while a text field in it has the focus, with `data-above-keyboard` on
// it. Browsers lay the page out as if the keyboard were not there: only the
// visual viewport shrinks, and it may move down to show the field.
//
// iOS may leave the visual viewport too low or moved once the keyboard has
// closed, so its size counts only while a field has the focus, and compared to
// what it was before.
//
// Returns a function that stops it.
export function fitAboveKeyboard(
	box: HTMLElement | null,
): (() => void) | undefined {
	const viewport = window.visualViewport;
	// jsdom has none.
	if (box === null || viewport === null || viewport === undefined) return;

	// Zooming in shrinks the visual viewport as well.
	const covered = () =>
		document.documentElement.clientHeight - viewport.height * viewport.scale;

	let typing = focusedField() !== null;
	let leftAt = Number.NEGATIVE_INFINITY;
	let coveredWhenClosed = 0;
	let fitted: number | null = null;
	let frame = 0;

	const release = () => {
		if (fitted === null) return;
		fitted = null;
		delete box.dataset.aboveKeyboard;
		for (const property of ["position", "inset", "height"]) {
			box.style.removeProperty(property);
		}
	};
	const update = () => {
		frame = 0;
		const field = focusedField();
		if (field === null && typing) leftAt = performance.now();
		typing = field !== null;
		if (field === null || !box.contains(field)) {
			release();
			return;
		}
		if (Math.abs(viewport.scale - 1) > 0.01) return;
		if (covered() <= coveredWhenClosed + 1) {
			release();
			return;
		}
		const { height } = viewport;
		box.dataset.aboveKeyboard = "";
		box.style.position = "fixed";
		box.style.inset = `${Math.max(0, viewport.offsetTop)}px 0px auto`;
		box.style.height = `${height}px`;
		if (fitted !== height) {
			fitted = height;
			reveal(field, height);
		}
	};
	// Not at once when the focus leaves: a tap on a button takes the focus from
	// the field first, and must still find the button in its place.
	const schedule = () => {
		if (frame === 0) frame = requestAnimationFrame(update);
	};
	const onFocusIn = () => {
		// The keyboard opens only after this.
		if (!typing && performance.now() - leftAt > CLOSING_MS) {
			coveredWhenClosed = Math.max(0, covered());
		}
		schedule();
	};

	viewport.addEventListener("resize", schedule);
	viewport.addEventListener("scroll", schedule);
	document.addEventListener("focusin", onFocusIn);
	document.addEventListener("focusout", schedule);
	return () => {
		viewport.removeEventListener("resize", schedule);
		viewport.removeEventListener("scroll", schedule);
		document.removeEventListener("focusin", onFocusIn);
		document.removeEventListener("focusout", schedule);
		cancelAnimationFrame(frame);
		release();
	};
}
