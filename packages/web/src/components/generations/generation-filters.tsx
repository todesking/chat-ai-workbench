import { X } from "lucide-react";
import { useId } from "react";
import {
	GENERATION_PURPOSES,
	GENERATION_STATUSES,
	type GenerationListChange,
	type GenerationListSearch,
} from "../../lib/generation-list.ts";
import { Button } from "../ui/button.tsx";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "../ui/select.tsx";
import { Switch } from "../ui/switch.tsx";

// Select items cannot have an empty value.
const ALL = "all";

function FilterSelect<T extends string>({
	label,
	value,
	options,
	onChange,
}: {
	label: string;
	value: T | undefined;
	options: readonly T[];
	onChange: (value: T | undefined) => void;
}) {
	const id = useId();
	return (
		<div className="flex items-center gap-2">
			<label htmlFor={id} className="text-xs font-medium">
				{label}
			</label>
			<Select
				value={value ?? ALL}
				onValueChange={(next) =>
					onChange(options.find((option) => option === next))
				}
			>
				<SelectTrigger id={id} size="sm" className="w-32">
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					<SelectItem value={ALL}>All</SelectItem>
					{options.map((option) => (
						<SelectItem key={option} value={option}>
							{option}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
		</div>
	);
}

function FilterChip({
	label,
	value,
	onRemove,
}: {
	label: string;
	value: string;
	onRemove: () => void;
}) {
	return (
		<li className="flex min-w-0 items-center gap-1 rounded-full border border-border bg-muted py-0.5 pr-0.5 pl-2.5 text-xs">
			<span className="text-muted-foreground">{label}:</span>
			<span className="max-w-60 truncate font-medium" title={value}>
				{value}
			</span>
			<Button
				type="button"
				variant="ghost"
				size="icon-xs"
				className="rounded-full"
				aria-label={`Remove the ${label.toLowerCase()} filter`}
				onClick={onRemove}
			>
				<X />
			</Button>
		</li>
	);
}

export function GenerationFilters({
	search,
	conversationTitle,
	providerName,
	onChange,
}: {
	search: GenerationListSearch;
	conversationTitle: string | undefined;
	// How a provider ID is shown.
	providerName: (id: string) => string;
	onChange: (change: GenerationListChange) => void;
}) {
	const trashId = useId();
	return (
		<div className="flex flex-col gap-3">
			<div className="flex flex-wrap items-center gap-x-5 gap-y-2">
				<FilterSelect
					label="Purpose"
					value={search.purpose}
					options={GENERATION_PURPOSES}
					onChange={(purpose) => onChange({ purpose })}
				/>
				<FilterSelect
					label="Status"
					value={search.status}
					options={GENERATION_STATUSES}
					onChange={(status) => onChange({ status })}
				/>
				<div className="flex items-center gap-2">
					<Switch
						id={trashId}
						checked={search.includeDeleted === true}
						onCheckedChange={(checked) =>
							onChange({ includeDeleted: checked === true })
						}
					/>
					<label htmlFor={trashId} className="text-xs font-medium">
						Include conversations in the trash
					</label>
				</div>
			</div>
			{(search.conversationId !== undefined ||
				search.provider !== undefined ||
				search.model !== undefined) && (
				<ul aria-label="Filters" className="flex flex-wrap gap-2">
					{search.conversationId !== undefined && (
						<FilterChip
							label="Conversation"
							value={conversationTitle ?? search.conversationId}
							onRemove={() => onChange({ conversationId: undefined })}
						/>
					)}
					{search.provider !== undefined && (
						<FilterChip
							label="Provider"
							value={providerName(search.provider)}
							onRemove={() => onChange({ provider: undefined })}
						/>
					)}
					{search.model !== undefined && (
						<FilterChip
							label="Model"
							value={search.model}
							onRemove={() => onChange({ model: undefined })}
						/>
					)}
				</ul>
			)}
		</div>
	);
}
