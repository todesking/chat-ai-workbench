import { Button } from "../../components/ui/button.tsx";

// Submits the form it is in, or the one with the ID `form`.
export function SaveButton({
	form,
	saving,
	disabled,
}: {
	form?: string;
	saving: boolean;
	disabled: boolean;
}) {
	return (
		<Button type="submit" form={form} size="sm" disabled={disabled || saving}>
			{/* As wide as "Saving..." all the time, so that saving does not move
			    what is beside it. */}
			<span className="grid">
				<span aria-hidden className="invisible col-start-1 row-start-1">
					Saving...
				</span>
				<span className="col-start-1 row-start-1">
					{saving ? "Saving..." : "Save"}
				</span>
			</span>
		</Button>
	);
}
