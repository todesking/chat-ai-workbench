import { cn } from "cn";
import { useId } from "react";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "../ui/select.tsx";
import { Field, type FieldProps } from "./field.tsx";

export type SelectOption<T extends string> = {
	value: T;
	label: string;
	disabled?: boolean;
};

// Radix gives the empty value a meaning of its own (nothing chosen), and an
// item cannot have it. Options are prefixed so that none of them, whatever its
// value, is taken for the empty value or for "not set".
const UNSET = "unset";
const CHOSEN = "=";

type SelectBoxProps<T extends string> = {
	options: readonly SelectOption<T>[];
	// A value outside the options shows the placeholder.
	value: T | null;
	placeholder?: string;
	disabled?: boolean;
	size?: "sm" | "default";
	className?: string;
	id?: string;
	"aria-invalid"?: boolean;
	"aria-describedby"?: string;
} & (
	| {
			// The label of a first item that stands for null.
			emptyLabel: string;
			onChange: (value: T | null) => void;
	  }
	| { emptyLabel?: undefined; onChange: (value: T) => void }
);

export function SelectBox<T extends string>(props: SelectBoxProps<T>) {
	const {
		options,
		value,
		placeholder,
		disabled,
		emptyLabel,
		onChange: _,
		...trigger
	} = props;
	let selected = "";
	if (value === null) {
		if (emptyLabel !== undefined) selected = UNSET;
	} else if (options.some((option) => option.value === value)) {
		selected = `${CHOSEN}${value}`;
	}
	const choose = (item: string) => {
		if (item === UNSET) {
			if (props.emptyLabel !== undefined) props.onChange(null);
			return;
		}
		const option = options.find(({ value }) => `${CHOSEN}${value}` === item);
		if (option !== undefined) props.onChange(option.value);
	};
	return (
		<Select value={selected} disabled={disabled} onValueChange={choose}>
			<SelectTrigger {...trigger}>
				<SelectValue placeholder={placeholder} />
			</SelectTrigger>
			<SelectContent>
				{emptyLabel !== undefined && (
					<SelectItem value={UNSET}>{emptyLabel}</SelectItem>
				)}
				{options.map((option) => (
					<SelectItem
						key={option.value}
						value={`${CHOSEN}${option.value}`}
						disabled={option.disabled}
					>
						{option.label}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}

// A select in a field, as wide as the field unless `className` tells otherwise.
export function SelectField<T extends string>({
	label,
	error,
	hint,
	className,
	...select
}: FieldProps & SelectBoxProps<T>) {
	return (
		<Field label={label} error={error} hint={hint}>
			{(control) => (
				<SelectBox
					{...select}
					{...control}
					className={cn("w-full", className)}
				/>
			)}
		</Field>
	);
}

// A small select with its label on the left.
export function InlineSelect<T extends string>({
	label,
	...select
}: { label: string } & SelectBoxProps<T>) {
	const id = useId();
	return (
		<div className="flex items-center gap-2">
			<label htmlFor={id} className="text-xs font-medium">
				{label}
			</label>
			<SelectBox size="sm" {...select} id={id} />
		</div>
	);
}
