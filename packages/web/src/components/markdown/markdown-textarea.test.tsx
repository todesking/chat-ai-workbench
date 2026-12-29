import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Field } from "../common/field.tsx";
import { loadHighlighter } from "./highlighter.ts";
import { MarkdownTextarea } from "./markdown-textarea.tsx";

vi.mock("./highlighter.ts", async (importOriginal) => {
	const original = await importOriginal<typeof import("./highlighter.ts")>();
	return { ...original, loadHighlighter: vi.fn(original.loadHighlighter) };
});

function Prompt({ initial = "", error }: { initial?: string; error?: string }) {
	const [value, setValue] = useState(initial);
	return (
		<Field label="Prompt" error={error}>
			{(control) => (
				<MarkdownTextarea
					{...control}
					placeholder="None"
					value={value}
					onChange={(event) => setValue(event.target.value)}
				/>
			)}
		</Field>
	);
}

const field = () => screen.getByRole("textbox", { name: "Prompt" });
const layer = (container: HTMLElement) =>
	container.querySelector("[data-slot=textarea-layer]");
const layerLines = (container: HTMLElement) =>
	Array.from(
		layer(container)?.firstElementChild?.children ?? [],
		(line) => line.textContent,
	);

beforeEach(() => {
	vi.mocked(loadHighlighter).mockClear();
});

describe("MarkdownTextarea", () => {
	it("is a text box with its name, value and error", async () => {
		const { container } = render(
			<Prompt initial={"# Title\n"} error="Too long" />,
		);
		await waitFor(() => expect(layer(container)).not.toBeNull());
		expect(screen.getAllByRole("textbox")).toEqual([field()]);
		expect(field()).toHaveValue("# Title\n");
		expect(field()).toBeInvalid();
		expect(field()).toHaveAccessibleDescription("Too long");
	});

	it("draws the current text in colors, hidden from assistive technology", async () => {
		const user = userEvent.setup();
		const { container } = render(<Prompt initial={"# Title\r\ntext"} />);
		await waitFor(() => expect(layer(container)).not.toBeNull());
		expect(layer(container)).toHaveAttribute("aria-hidden", "true");
		expect(layer(container)).toHaveAttribute("inert");
		expect(layerLines(container)).toEqual(["# Title", "text"]);
		expect(layer(container)?.querySelector("span")).toHaveTextContent(
			"# Title",
		);
		await user.type(field(), "{Enter}- `a`{Enter}");
		expect(field()).toHaveValue("# Title\ntext\n- `a`\n");
		expect(layerLines(container)).toEqual(["# Title", "text", "- `a`", ""]);
	});

	it("shows its placeholder while empty", async () => {
		const user = userEvent.setup();
		const { container } = render(<Prompt initial="a" />);
		await waitFor(() => expect(layer(container)).not.toBeNull());
		await user.clear(field());
		expect(layer(container)).toBeNull();
		expect(field()).toHaveAttribute("placeholder", "None");
	});

	it("can be edited when the highlighter does not load", async () => {
		vi.mocked(loadHighlighter).mockRejectedValue(new Error("offline"));
		const user = userEvent.setup();
		const { container } = render(<Prompt initial="# Title" />);
		await user.type(field(), "s");
		expect(loadHighlighter).toHaveBeenCalled();
		expect(field()).toHaveValue("# Titles");
		expect(layer(container)).toBeNull();
	});
});
