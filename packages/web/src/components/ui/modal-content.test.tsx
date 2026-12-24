import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type ReactNode, StrictMode, useState } from "react";
import { describe, expect, it } from "vitest";
import { Dialog, DialogContent, DialogTitle } from "./dialog.tsx";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSub,
	DropdownMenuSubContent,
	DropdownMenuSubTrigger,
	DropdownMenuTrigger,
} from "./dropdown-menu.tsx";
import { Sheet, SheetContent, SheetTitle } from "./sheet.tsx";

type LayerProps = {
	open: boolean;
	setOpen: (open: boolean) => void;
	title?: string;
	onCloseAutoFocus?: (event: Event) => void;
	children?: ReactNode;
};

function TestDialog({
	open,
	setOpen,
	title = "Layer",
	children,
	...props
}: LayerProps) {
	return (
		<Dialog open={open} onOpenChange={setOpen}>
			<DialogContent aria-describedby={undefined} {...props}>
				<DialogTitle>{title}</DialogTitle>
				{/* Gets the focus before Radix looks at it. */}
				<input aria-label={`${title} text`} autoFocus />
				{children}
			</DialogContent>
		</Dialog>
	);
}

function TestSheet({
	open,
	setOpen,
	title = "Layer",
	children,
	...props
}: LayerProps) {
	return (
		<Sheet open={open} onOpenChange={setOpen}>
			<SheetContent aria-describedby={undefined} {...props}>
				<SheetTitle>{title}</SheetTitle>
				{children}
			</SheetContent>
		</Sheet>
	);
}

type Layer = typeof TestDialog;

function Opener(
	props: Pick<LayerProps, "onCloseAutoFocus"> & {
		Layer: Layer;
		mounted?: "always" | "open";
		removed?: boolean;
	},
) {
	const { Layer, mounted = "always", removed = false, ...layer } = props;
	const [open, setOpen] = useState(false);
	return (
		<>
			{!(removed && open) && (
				<button type="button" onClick={() => setOpen(true)}>
					Open
				</button>
			)}
			<button type="button">Other</button>
			{(open || mounted === "always") && (
				<Layer open={open} setOpen={setOpen} {...layer} />
			)}
		</>
	);
}

function Menu({ Layer }: { Layer: Layer }) {
	const [open, setOpen] = useState(false);
	return (
		<>
			<DropdownMenu>
				<DropdownMenuTrigger>Actions</DropdownMenuTrigger>
				<DropdownMenuContent>
					<DropdownMenuItem onSelect={() => setOpen(true)}>
						Edit
					</DropdownMenuItem>
					<DropdownMenuSub>
						<DropdownMenuSubTrigger>More</DropdownMenuSubTrigger>
						<DropdownMenuSubContent>
							<DropdownMenuItem onSelect={() => setOpen(true)}>
								Rename
							</DropdownMenuItem>
						</DropdownMenuSubContent>
					</DropdownMenuSub>
				</DropdownMenuContent>
			</DropdownMenu>
			{open && <Layer open setOpen={setOpen} />}
		</>
	);
}

function Nested({ Layer }: { Layer: Layer }) {
	const [outer, setOuter] = useState(false);
	const [inner, setInner] = useState(false);
	return (
		<>
			<button type="button" onClick={() => setOuter(true)}>
				Open
			</button>
			<Layer open={outer} setOpen={setOuter} title="Outer">
				<button type="button" onClick={() => setInner(true)}>
					Go on
				</button>
				<Layer open={inner} setOpen={setInner} title="Inner" />
			</Layer>
		</>
	);
}

const button = (name: string) => screen.getByRole("button", { name });
const item = (name: string) => screen.findByRole("menuitem", { name });

async function closed() {
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	// Radix gives the focus back in a timeout.
	await new Promise((resolve) => setTimeout(resolve, 10));
}

describe.each([
	{ name: "Dialog", Layer: TestDialog },
	{ name: "Sheet", Layer: TestSheet },
])("the focus after closing a $name", ({ Layer }) => {
	it.each(["always", "open"] as const)(
		"returns to the button that opened it (mounted: %s)",
		async (mounted) => {
			const user = userEvent.setup();
			render(
				<StrictMode>
					<Opener Layer={Layer} mounted={mounted} />
				</StrictMode>,
			);
			for (const close of [
				() => user.keyboard("{Escape}"),
				() => user.click(button("Close")),
			]) {
				await user.click(button("Open"));
				const dialog = screen.getByRole("dialog");
				expect(dialog.contains(document.activeElement)).toBe(true);
				await close();
				await closed();
				expect(button("Open")).toHaveFocus();
			}
		},
	);

	it("stays on the page when the button is gone", async () => {
		const user = userEvent.setup();
		render(<Opener Layer={Layer} removed mounted="open" />);
		const opener = button("Open");
		await user.click(opener);
		fireEvent.keyDown(document.body, { key: "Escape" });
		await closed();
		expect(document.body).not.toContainElement(opener);
		expect(document.body).toHaveFocus();
	});

	it("is not taken back from where it was moved", async () => {
		const user = userEvent.setup();
		render(
			<Opener Layer={Layer} onCloseAutoFocus={() => button("Other").focus()} />,
		);
		await user.click(button("Open"));
		await user.keyboard("{Escape}");
		await closed();
		expect(button("Other")).toHaveFocus();
	});

	it("is left alone when the default is prevented", async () => {
		const user = userEvent.setup();
		render(
			<Opener
				Layer={Layer}
				onCloseAutoFocus={(event) => event.preventDefault()}
			/>,
		);
		await user.click(button("Open"));
		await user.keyboard("{Escape}");
		await closed();
		expect(document.body).toHaveFocus();
	});

	it("returns to the button of the menu it was opened from", async () => {
		const user = userEvent.setup();
		render(<Menu Layer={Layer} />);
		const actions = button("Actions");

		await user.click(actions);
		await user.click(await item("Edit"));
		await screen.findByRole("dialog");
		await user.keyboard("{Escape}");
		await closed();
		expect(actions).toHaveFocus();

		await user.keyboard("{Enter}");
		(await item("More")).focus();
		await user.keyboard("{ArrowRight}");
		(await item("Rename")).focus();
		await user.keyboard("{Enter}");
		await screen.findByRole("dialog");
		await user.keyboard("{Escape}");
		await closed();
		expect(actions).toHaveFocus();
	});

	it("goes back through nested ones", async () => {
		const user = userEvent.setup();
		render(<Nested Layer={Layer} />);
		await user.click(button("Open"));
		await user.click(button("Go on"));
		await user.keyboard("{Escape}");
		await waitFor(() => expect(button("Go on")).toHaveFocus());
		await user.keyboard("{Escape}");
		await closed();
		expect(button("Open")).toHaveFocus();
	});
});
