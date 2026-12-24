import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { InlineSelect, SelectBox, SelectField } from "./select-field.tsx";

const FRUITS = [
	{ value: "apple", label: "Apple" },
	{ value: "pear", label: "Pear" },
] as const;

const select = () => screen.getByRole("combobox");

async function choose(name: string) {
	await userEvent.click(select());
	await userEvent.click(screen.getByRole("option", { name }));
}

describe("SelectBox", () => {
	it("shows the label of the value and reports the chosen one", async () => {
		const onChange = vi.fn<(value: "apple" | "pear") => void>();
		render(<SelectBox options={FRUITS} value="apple" onChange={onChange} />);
		expect(select()).toHaveTextContent("Apple");
		await choose("Pear");
		expect(onChange.mock.calls).toEqual([["pear"]]);
	});

	it("reports null for the empty item, which comes first", async () => {
		const onChange = vi.fn<(value: "apple" | "pear" | null) => void>();
		const { rerender } = render(
			<SelectBox
				emptyLabel="None"
				options={FRUITS}
				value="apple"
				onChange={onChange}
			/>,
		);
		await userEvent.click(select());
		expect(
			screen.getAllByRole("option").map((option) => option.textContent),
		).toEqual(["None", "Apple", "Pear"]);
		await userEvent.click(screen.getByRole("option", { name: "None" }));
		expect(onChange.mock.calls).toEqual([[null]]);

		rerender(
			<SelectBox
				emptyLabel="None"
				options={FRUITS}
				value={null}
				onChange={onChange}
			/>,
		);
		expect(select()).toHaveTextContent("None");
	});

	// The first two are the values used internally.
	it.each(["unset", "=", "=unset", ""])(
		"tells the value %j from the empty item",
		async (value) => {
			const onChange = vi.fn<(value: string | null) => void>();
			const props = {
				emptyLabel: "None",
				options: [{ value, label: "Odd" }],
				onChange,
			};
			const { rerender } = render(<SelectBox {...props} value={null} />);
			expect(select()).toHaveTextContent("None");
			await choose("Odd");
			expect(onChange.mock.calls).toEqual([[value]]);

			rerender(<SelectBox {...props} value={value} />);
			expect(select()).toHaveTextContent("Odd");
			await choose("None");
			expect(onChange).toHaveBeenLastCalledWith(null);
		},
	);

	it("shows the placeholder for a value outside the options", () => {
		const props = {
			options: [{ value: "apple", label: "Apple" }],
			placeholder: "Choose a fruit",
			onChange: () => {},
		};
		const { rerender } = render(<SelectBox {...props} value="plum" />);
		expect(select()).toHaveTextContent("Choose a fruit");
		rerender(<SelectBox {...props} value={null} />);
		expect(select()).toHaveTextContent("Choose a fruit");
	});
});

describe("SelectField", () => {
	it("is named by its label and described by its error", () => {
		render(
			<SelectField
				label="Fruit"
				error="Not in season"
				options={FRUITS}
				value="pear"
				onChange={() => {}}
			/>,
		);
		const field = screen.getByRole("combobox", { name: "Fruit" });
		expect(field).toHaveTextContent("Pear");
		expect(field).toBeInvalid();
		expect(field).toHaveAccessibleDescription("Not in season");
	});
});

describe("InlineSelect", () => {
	it("is named by its label", () => {
		render(
			<InlineSelect
				label="Fruit"
				options={FRUITS}
				value="pear"
				onChange={() => {}}
			/>,
		);
		expect(screen.getByRole("combobox", { name: "Fruit" })).toHaveTextContent(
			"Pear",
		);
	});
});
