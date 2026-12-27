import { cn } from "cn";
import type { ReactNode } from "react";
import { useMounted } from "../../lib/use-mounted.ts";
import { Button } from "../ui/button.tsx";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "../ui/dialog.tsx";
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
	// Whether a failure is shown here; false when the caller shows it.
	showError?: boolean;
};

// The open dialog around a `DialogForm`, for one that shows something else
// before its form; others use `FormDialog`. Keep the form mounted from then on:
// one that is gone does not close the dialog.
export function DialogFrame({
	title,
	description,
	size = "small",
	onOpenChange,
	children,
}: FrameProps) {
	return (
		<Dialog open onOpenChange={onOpenChange}>
			<DialogContent
				className={cn(
					size === "large" && "flex max-h-11/12 flex-col pb-0 sm:max-w-2xl",
				)}
			>
				<DialogHeader>
					<DialogTitle>{title}</DialogTitle>
					<DialogDescription>{description}</DialogDescription>
				</DialogHeader>
				{children}
			</DialogContent>
		</Dialog>
	);
}

export function DialogForm({
	size = "small",
	submitLabel,
	onSubmit,
	invalid = false,
	submitDisabled = false,
	showError = true,
	onOpenChange,
	children,
}: FormProps) {
	const mounted = useMounted();
	const { submit, pending, error } = useSubmit(async () => {
		const submitted = (await onSubmit()) !== false;
		// Once closed, it would close the one opened after it.
		if (submitted && mounted.current) onOpenChange(false);
	});
	const large = size === "large";
	const messageClass = cn("text-xs text-destructive", large && "mr-auto");
	const message =
		showError && error !== null ? (
			<p role="alert" className={messageClass}>
				{error}
			</p>
		) : (
			invalid && (
				<p className={messageClass}>Fix the highlighted fields first.</p>
			)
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
				<Button
					type="button"
					variant="outline"
					onClick={() => onOpenChange(false)}
				>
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
