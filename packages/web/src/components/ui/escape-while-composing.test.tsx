import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Dialog, DialogContent, DialogTitle } from "./dialog.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "./popover.tsx";
import { Sheet, SheetContent, SheetTitle } from "./sheet.tsx";

type LayerProps = {
	onClose: () => void;
	onEscapeKeyDown: (event: KeyboardEvent) => void;
};

const layers = [
	{
		name: "Dialog",
		Layer: ({ onClose, onEscapeKeyDown }: LayerProps) => (
			<Dialog open onOpenChange={onClose}>
				<DialogContent
					aria-describedby={undefined}
					onEscapeKeyDown={onEscapeKeyDown}
				>
					<DialogTitle>Layer</DialogTitle>
					<input aria-label="Text" />
				</DialogContent>
			</Dialog>
		),
	},
	{
		name: "Sheet",
		Layer: ({ onClose, onEscapeKeyDown }: LayerProps) => (
			<Sheet open onOpenChange={onClose}>
				<SheetContent
					aria-describedby={undefined}
					onEscapeKeyDown={onEscapeKeyDown}
				>
					<SheetTitle>Layer</SheetTitle>
					<input aria-label="Text" />
				</SheetContent>
			</Sheet>
		),
	},
	{
		name: "Popover",
		Layer: ({ onClose, onEscapeKeyDown }: LayerProps) => (
			<Popover open onOpenChange={onClose}>
				<PopoverTrigger>Open</PopoverTrigger>
				<PopoverContent onEscapeKeyDown={onEscapeKeyDown}>
					<input aria-label="Text" />
				</PopoverContent>
			</Popover>
		),
	},
];

const composing = [{ isComposing: true }, { keyCode: 229 }];

describe.each(layers)("Escape in a $name", ({ Layer }) => {
	it.each(composing)("keeps it open during a conversion (%o)", (init) => {
		const onClose = vi.fn();
		const onEscapeKeyDown = vi.fn();
		render(<Layer onClose={onClose} onEscapeKeyDown={onEscapeKeyDown} />);
		fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape", ...init });
		expect(onClose).not.toHaveBeenCalled();
		expect(onEscapeKeyDown).toHaveBeenCalledOnce();
	});

	it("closes it otherwise", () => {
		const onClose = vi.fn();
		const onEscapeKeyDown = vi.fn();
		render(<Layer onClose={onClose} onEscapeKeyDown={onEscapeKeyDown} />);
		fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });
		expect(onClose).toHaveBeenCalledOnce();
		expect(onEscapeKeyDown).toHaveBeenCalledOnce();
	});
});

describe("Escape in a popover in a dialog", () => {
	it("closes neither during a conversion, then only the popover", () => {
		const closeDialog = vi.fn();
		const closePopover = vi.fn();
		render(
			<Dialog open onOpenChange={closeDialog}>
				<DialogContent aria-describedby={undefined}>
					<DialogTitle>Outer</DialogTitle>
					<Popover open onOpenChange={closePopover}>
						<PopoverTrigger>Open</PopoverTrigger>
						<PopoverContent>
							<input aria-label="Text" />
						</PopoverContent>
					</Popover>
				</DialogContent>
			</Dialog>,
		);
		const box = screen.getByRole("textbox");
		fireEvent.keyDown(box, { key: "Escape", isComposing: true });
		expect(closePopover).not.toHaveBeenCalled();
		expect(closeDialog).not.toHaveBeenCalled();

		fireEvent.keyDown(box, { key: "Escape" });
		expect(closePopover).toHaveBeenCalledOnce();
		expect(closeDialog).not.toHaveBeenCalled();
	});
});
