import { cn } from "cn";
import {
	createContext,
	type FocusEvent,
	type ReactNode,
	type RefObject,
	useContext,
	useRef,
} from "react";
import { Button } from "../ui/button.tsx";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "../ui/dialog.tsx";
import { SubmitError } from "./submit-error.tsx";
import {
	type Changes,
	type UnsavedChanges,
	useConfirmDiscard,
	useUnsavedChanges,
} from "./unsaved-changes.tsx";
import { useSubmit } from "./use-submit.ts";

type FrameProps = {
	title: string;
	description: string;
	// "large" is for many fields, which scroll between the title and the buttons.
	size?: "small" | "large";
	onOpenChange: (open: boolean) => void;
	children: ReactNode;
};

type FormProps = Pick<FrameProps, "size" | "onOpenChange" | "children"> & {
	submitLabel: string;
	// The dialog closes once this resolves, unless with `false`: nothing was
	// submitted, as a field is not valid.
	onSubmit: () => Promise<unknown>;
	// Tells that fields are marked with errors.
	invalid?: boolean;
	submitDisabled?: boolean;
	// Whether the input differs from what the dialog opened with.
	unsaved: boolean;
	// What the input is for, as in "the project name", to ask before it is lost.
	target: string;
	// See `useSubmit`.
	failureTitle: string | null;
};

type Frame = {
	// The changes in the dialog, which asks about them before it closes.
	changes: RefObject<UnsavedChanges | null>;
	// Closes the dialog at the user's wish.
	close: () => void;
};

const FrameContext = createContext<Frame | null>(null);

// The open dialog around a `DialogForm`, for one that shows something else
// before its form, or around other input that calls `useDialogInput`; others use
// `FormDialog`. Keep the form mounted from then on: one that is gone does not
// close the dialog.
export function DialogFrame({
	title,
	description,
	size = "small",
	onOpenChange,
	children,
}: FrameProps) {
	const changes = useRef<UnsavedChanges | null>(null);
	// The field the focus was in last.
	const field = useRef<HTMLElement | null>(null);
	const confirmDiscard = useConfirmDiscard();

	const close = () => {
		if (!changes.current?.current.unsaved) {
			onOpenChange(false);
			return;
		}
		// Gets the focus back, instead of the button pressed, when the user goes
		// on editing.
		field.current?.focus({ preventScroll: true });
		// The form closes the dialog when its changes are discarded.
		void confirmDiscard([changes.current]);
	};

	const trackField = ({ currentTarget, target }: FocusEvent) => {
		if (
			target instanceof HTMLElement &&
			target !== currentTarget &&
			// Not in a list opened from a field, which is in a portal.
			currentTarget.contains(target) &&
			target.closest("[data-slot=dialog-footer], [data-slot=dialog-close]") ===
				null
		) {
			field.current = target;
		}
	};

	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open) close();
			}}
		>
			<DialogContent
				className={cn(
					size === "large" && "flex max-h-11/12 flex-col pb-0 sm:max-w-2xl",
				)}
				// A stray click would lose the input.
				onInteractOutside={(event) => event.preventDefault()}
				onFocus={trackField}
			>
				<DialogHeader>
					<DialogTitle>{title}</DialogTitle>
					<DialogDescription>{description}</DialogDescription>
				</DialogHeader>
				<FrameContext value={{ changes, close }}>{children}</FrameContext>
			</DialogContent>
		</Dialog>
	);
}

// Has the `DialogFrame` around it ask about these changes before it closes, and
// gives a function to close it so.
export function useDialogInput(changes: Changes): () => void {
	const frame = useContext(FrameContext);
	if (frame === null) throw new Error("No DialogFrame");
	useUnsavedChanges(changes, frame.changes);
	return frame.close;
}

export function DialogForm({
	size = "small",
	submitLabel,
	onSubmit,
	invalid = false,
	submitDisabled = false,
	unsaved,
	target,
	failureTitle,
	onOpenChange,
	children,
}: FormProps) {
	const { submit, pending, error } = useSubmit(onSubmit, {
		failureTitle,
		onClose: () => onOpenChange(false),
	});
	const close = useDialogInput({
		// What is being submitted is not lost with the dialog.
		unsaved: unsaved && !pending,
		target,
		// Also for a navigation that would leave the dialog open.
		onDiscard: () => onOpenChange(false),
	});

	const large = size === "large";
	const placement = large ? "mr-auto" : undefined;
	const message =
		error === null && invalid ? (
			<p className={cn("text-sm text-destructive", placement)}>
				Fix the highlighted fields first.
			</p>
		) : (
			<SubmitError error={error} className={placement} />
		);

	return (
		<form
			className={cn("flex flex-col gap-4", large && "min-h-0 flex-1")}
			onSubmit={(event) => {
				event.preventDefault();
				// React events pass through portals to a form around the dialog.
				event.stopPropagation();
				if (!submitDisabled) void submit();
			}}
		>
			{large ? (
				<div className="-mx-4 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-1">
					{children}
				</div>
			) : (
				<>
					{children}
					{message}
				</>
			)}
			<DialogFooter className={cn(large && "mb-0 items-center")}>
				{large && message}
				<Button type="button" variant="outline" onClick={close}>
					Cancel
				</Button>
				<Button type="submit" disabled={submitDisabled || pending}>
					{submitLabel}
				</Button>
			</DialogFooter>
		</form>
	);
}

// An open dialog with a form; render it only while it should be shown.
export function FormDialog({
	title,
	description,
	...form
}: FrameProps & FormProps) {
	return (
		<DialogFrame
			title={title}
			description={description}
			size={form.size}
			onOpenChange={form.onOpenChange}
		>
			<DialogForm {...form} />
		</DialogFrame>
	);
}
