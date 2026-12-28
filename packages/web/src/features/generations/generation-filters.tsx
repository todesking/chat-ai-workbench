import { useId } from "react";
import {
	GENERATION_PURPOSES,
	GENERATION_STATUSES,
	type GenerationListChange,
	type GenerationListSearch,
} from "../../api/generation-list.ts";
import { FilterChip } from "../../components/common/filter-chip.tsx";
import { InlineSelect } from "../../components/common/select-field.tsx";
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

function FilterItem({
	label,
	value,
	onRemove,
}: {
	label: string;
	value: string;
	onRemove: () => void;
}) {
	return (
		<li className="min-w-0">
			<FilterChip
				label={label}
				value={value}
				valueClassName="max-w-60"
				removeLabel={`Remove the ${label.toLowerCase()} filter`}
				onRemove={onRemove}
			/>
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
						<FilterItem
							label="Conversation"
							value={conversationTitle ?? search.conversationId}
							onRemove={() => onChange({ conversationId: undefined })}
						/>
					)}
					{search.provider !== undefined && (
						<FilterItem
							label="Provider"
							value={providerName(search.provider)}
							onRemove={() => onChange({ provider: undefined })}
						/>
					)}
					{search.model !== undefined && (
						<FilterItem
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
