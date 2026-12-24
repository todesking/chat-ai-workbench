import { ChevronDownIcon } from "lucide-react";
import { useState } from "react";
import { Button } from "../../components/ui/button.tsx";
import {
	Command,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
} from "../../components/ui/command.tsx";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "../../components/ui/popover.tsx";
import { isImeKeyEvent } from "../../lib/ime.ts";
import {
	filterModels,
	groupModels,
	type ModelOption,
	modelLabel,
} from "./model-filter.ts";

const USE_QUERY = "use-query";
const CLEAR = "clear";

function itemValue(id: string): string {
	return `model:${id}`;
}

// Keys that cmdk's root would take over (list navigation) but that the search
// box needs for editing text.
export function keepsTextEditing(event: {
	key: string;
	ctrlKey: boolean;
	nativeEvent: { isComposing: boolean; keyCode?: number };
}): boolean {
	if (isImeKeyEvent(event.nativeEvent)) return false;
	if (event.key === "Home" || event.key === "End") return true;
	const key = event.key.toLowerCase();
	return event.ctrlKey && (key === "k" || key === "j");
}

function ModelText({ model }: { model: ModelOption }) {
	const label = modelLabel(model);
	return (
		<span className="flex min-w-0 items-baseline gap-2">
			<span className="truncate">{model.id}</span>
			{label !== undefined && " "}
			{label !== undefined && (
				<span className="truncate text-xs text-muted-foreground">{label}</span>
			)}
		</span>
	);
}

// The model field: a button showing the model that opens a searchable list.
// Names outside the list can be used through the search box, and an empty
// value means no model is set.
export function ModelCombobox({
	id,
	value,
	models,
	onChange,
	...aria
}: {
	id: string;
	value: string;
	models: readonly ModelOption[];
	onChange: (model: string) => void;
	"aria-invalid"?: boolean;
	"aria-describedby"?: string;
}) {
	const [open, setOpen] = useState(false);
	const [query, setQuery] = useState("");
	const current = models.find((model) => model.id === value);
	const typed = query.trim();
	const groups = groupModels(filterModels(models, query));

	const openChange = (next: boolean) => {
		setOpen(next);
		if (next) setQuery("");
	};
	const choose = (model: string) => {
		onChange(model);
		setOpen(false);
	};

	return (
		<Popover modal open={open} onOpenChange={openChange}>
			<PopoverTrigger asChild>
				<Button
					id={id}
					type="button"
					variant="outline"
					role="combobox"
					aria-expanded={open}
					className="w-full justify-between border-input bg-transparent pr-2 pl-2.5 font-normal"
					onKeyDown={(event) => {
						if (event.key === "ArrowDown" && !open) {
							event.preventDefault();
							openChange(true);
						}
					}}
					{...aria}
				>
					{value === "" ? (
						<span className="text-muted-foreground">Choose a model</span>
					) : (
						<ModelText model={current ?? { id: value }} />
					)}
					<ChevronDownIcon className="text-muted-foreground" />
				</Button>
			</PopoverTrigger>
			<PopoverContent width="trigger" align="start" className="p-0">
				<Command
					label="Search models"
					shouldFilter={false}
					defaultValue={current === undefined ? undefined : itemValue(value)}
				>
					<CommandInput
						placeholder="Search models..."
						value={query}
						onValueChange={setQuery}
						onKeyDown={(event) => {
							if (keepsTextEditing(event)) event.stopPropagation();
						}}
					/>
					<CommandList>
						{typed !== "" && !models.some((model) => model.id === typed) && (
							<CommandItem value={USE_QUERY} onSelect={() => choose(typed)}>
								<span className="truncate">Use "{typed}"</span>
							</CommandItem>
						)}
						{value !== "" && (
							<CommandItem value={CLEAR} onSelect={() => choose("")}>
								<span className="text-muted-foreground">Clear the model</span>
							</CommandItem>
						)}
						<CommandEmpty>No models</CommandEmpty>
						{groups.map((group) => (
							<CommandGroup key={group.heading ?? ""} heading={group.heading}>
								{group.models.map((model) => (
									<CommandItem
										key={model.id}
										value={itemValue(model.id)}
										data-checked={model.id === value}
										onSelect={() => choose(model.id)}
									>
										<ModelText model={model} />
									</CommandItem>
								))}
							</CommandGroup>
						))}
					</CommandList>
				</Command>
			</PopoverContent>
		</Popover>
	);
}
