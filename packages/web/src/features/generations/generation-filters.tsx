import { X } from "lucide-react";
import { useId } from "react";
import {
	GENERATION_PURPOSES,
	GENERATION_STATUSES,
	type GenerationListChange,
	type GenerationListSearch,
} from "../../api/generation-list.ts";
import { InlineSelect } from "../../components/common/select-field.tsx";
import { Button } from "../../components/ui/button.tsx";
import { Switch } from "../../components/ui/switch.tsx";
import { GENERATION_STATUS, PURPOSE_LABELS } from "./generation-status.ts";

const PURPOSE_OPTIONS = GENERATION_PURPOSES.map((value) => ({
	value,
	label: PURPOSE_LABELS[value],
}));
const STATUS_OPTIONS = GENERATION_STATUSES.map((value) => ({
	value,
	label: GENERATION_STATUS[value].label,
}));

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
				<InlineSelect
					label="Purpose"
					className="w-32"
					emptyLabel="All"
					options={PURPOSE_OPTIONS}
					value={search.purpose ?? null}
					onChange={(purpose) => onChange({ purpose: purpose ?? undefined })}
				/>
				<InlineSelect
					label="Status"
					className="w-32"
					emptyLabel="All"
					options={STATUS_OPTIONS}
					value={search.status ?? null}
					onChange={(status) => onChange({ status: status ?? undefined })}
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
