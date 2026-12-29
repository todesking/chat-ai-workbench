import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { Input } from "../ui/input.tsx";
import { CodeField, Field, TextField } from "./field.tsx";

describe("Field", () => {
	it("ties the control to its label and, while there is one, its error", () => {
		const field = (error?: string) => (
			<Field label="Name" error={error} hint="Shown in lists">
				{(control) => <Input {...control} />}
			</Field>
		);
		const { rerender } = render(field());
		const input = screen.getByLabelText("Name");
		expect(input).toBeValid();
		expect(input).not.toHaveAttribute("aria-describedby");
		expect(screen.getByText("Shown in lists")).toBeInTheDocument();

		rerender(field("Required"));
		expect(input).toBeInvalid();
		expect(input).toHaveAccessibleDescription("Required");
		expect(screen.queryByText("Shown in lists")).toBeNull();
	});

	it("shows a badge that is not in the control's name", () => {
		render(
			<Field label="Name" badge="New">
				{(control) => <Input {...control} />}
			</Field>,
		);
		expect(screen.getByText("New")).toBeInTheDocument();
		expect(screen.getByRole("textbox")).toHaveAccessibleName("Name");
	});

	it("keeps fields with the same label apart", () => {
		render(
			<>
				<Field label="Name" error="Required">
					{(control) => <Input {...control} />}
				</Field>
				<Field label="Name" error="Taken">
					{(control) => <Input {...control} />}
				</Field>
			</>,
		);
		const [first, second] = screen.getAllByLabelText("Name");
		expect(first).toHaveAccessibleDescription("Required");
		expect(second).toHaveAccessibleDescription("Taken");
	});
});

function Required({
	as: Component,
}: {
	as: typeof TextField | typeof CodeField;
}) {
	const [value, setValue] = useState("");
	return (
		<Component
			label="Models"
			error={value === "" ? "Required" : undefined}
			value={value}
			onChange={setValue}
		/>
	);
}

describe.each([
	["TextField", TextField],
	["CodeField", CodeField],
])("%s", (_, Component) => {
	it("reports the text and is described by its error", async () => {
		render(<Required as={Component} />);
		const input = screen.getByLabelText("Models");
		expect(input).toBeInvalid();
		expect(input).toHaveAccessibleDescription("Required");
		await userEvent.type(input, "abc");
		expect(input).toHaveValue("abc");
		expect(input).toBeValid();
	});
});
