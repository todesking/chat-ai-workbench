import { ChevronRight, Copy } from "lucide-react";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import { prettyJson } from "../../lib/generation-details.ts";
import { Button } from "../ui/button.tsx";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "../ui/collapsible.tsx";

export function Status({ children }: { children: ReactNode }) {
	return <p className="text-sm text-muted-foreground">{children}</p>;
}

export function JsonView({ value, label }: { value: unknown; label: string }) {
	return (
		<section aria-label={label}>
			<pre className="overflow-x-auto rounded-md bg-code-background p-3 font-mono text-xs break-words whitespace-pre-wrap">
				{typeof value === "string" ? value : JSON.stringify(value, null, 2)}
			</pre>
		</section>
	);
}

async function copyText(text: string) {
	try {
		await navigator.clipboard.writeText(text);
		toast.success("Copied to the clipboard");
	} catch (error) {
		toast.error("Could not copy the JSON", {
			description: error instanceof Error ? error.message : undefined,
		});
	}
}

// JSON hidden until expanded.
export function CollapsibleJson({
	label,
	value,
	copyable = false,
}: {
	label: string;
	value: unknown;
	copyable?: boolean;
}) {
	const [open, setOpen] = useState(false);
	const text = prettyJson(value);
	return (
		<Collapsible open={open} onOpenChange={setOpen}>
			<div className="flex items-center gap-1">
				<CollapsibleTrigger asChild>
					<Button type="button" variant="ghost" size="xs">
						<ChevronRight className={open ? "rotate-90" : undefined} />
						{label}
					</Button>
				</CollapsibleTrigger>
				{copyable && (
					<Button
						type="button"
						variant="ghost"
						size="icon-xs"
						aria-label={`Copy ${label}`}
						onClick={() => copyText(text)}
					>
						<Copy />
					</Button>
				)}
			</div>
			<CollapsibleContent className="pt-2">
				<JsonView label={label} value={text} />
			</CollapsibleContent>
		</Collapsible>
	);
}
