import { cn } from "cn";
import { type ComponentProps, type ReactNode, useId } from "react";
import { Input } from "../ui/input.tsx";
import { Textarea } from "../ui/textarea.tsx";
import { Badge } from "./badge.tsx";

type FieldControl = {
	id: string;
	"aria-invalid"?: boolean;
	"aria-describedby"?: string;
};

export type FieldProps = {
	label: string;
	error?: string;
	hint?: ReactNode;
};

// A labelled form control with its error, or else its hint. `children` gets
// the attributes that tie the control to the label and the error.
export function Field({
	label,
	badge,
	error,
	hint,
	children,
}: FieldProps & {
	// Beside the label, but not in the control's name.
	badge?: string;
	children: (control: FieldControl) => ReactNode;
}) {
	const id = useId();
	const labelElement = (
		<label htmlFor={id} className="text-xs font-medium">
			{label}
		</label>
	);
	return (
		<div className="flex min-w-0 flex-col gap-1.5">
			{badge === undefined ? (
				labelElement
			) : (
				<div className="flex flex-wrap items-center gap-x-2 gap-y-1">
					{labelElement}
					<Badge>{badge}</Badge>
				</div>
			)}
			{children({ id, ...invalidProps(id, error) })}
			{error !== undefined ? (
				<p id={`${id}-error`} className="text-xs text-destructive">
					{error}
				</p>
			) : (
				hint !== undefined && (
					<p className="text-xs text-muted-foreground">{hint}</p>
				)
			)}
		</div>
	);
}

function invalidProps(id: string, error: string | undefined) {
	return error === undefined
		? {}
		: { "aria-invalid": true, "aria-describedby": `${id}-error` };
}

type TextProps<Props> = FieldProps &
	Omit<Props, "id" | "value" | "onChange"> & {
		value: string;
		onChange: (value: string) => void;
	};

// A field with one line of text.
export function TextField({
	label,
	badge,
	error,
	hint,
	onChange,
	...input
}: TextProps<ComponentProps<typeof Input>> & { badge?: string }) {
	return (
		<Field label={label} badge={badge} error={error} hint={hint}>
			{(control) => (
				<Input
					autoComplete="off"
					{...input}
					{...control}
					onChange={(event) => onChange(event.target.value)}
				/>
			)}
		</Field>
	);
}

// A field with lines of code or JSON, in a small monospaced font.
export function CodeField({
	label,
	error,
	hint,
	className,
	onChange,
	...textarea
}: TextProps<ComponentProps<typeof Textarea>>) {
	return (
		<Field label={label} error={error} hint={hint}>
			{(control) => (
				<Textarea
					className={cn("font-mono text-xs md:text-xs", className)}
					spellCheck={false}
					{...textarea}
					{...control}
					onChange={(event) => onChange(event.target.value)}
				/>
			)}
		</Field>
	);
}
