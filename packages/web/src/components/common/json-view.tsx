import { Copy } from "lucide-react";
import { prettyJson } from "../../lib/format.ts";
import { Button } from "../ui/button.tsx";
import { copyText } from "./copy-text.ts";
import { Disclosure } from "./disclosure.tsx";

export function JsonView({ value, label }: { value: unknown; label: string }) {
	return (
		<section aria-label={label}>
			<pre className="overflow-x-auto rounded-md bg-code-background p-3 font-mono text-xs break-words whitespace-pre-wrap">
				{typeof value === "string" ? value : JSON.stringify(value, null, 2)}
			</pre>
		</section>
	);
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
	const text = prettyJson(value);
	return (
		<Disclosure
			label={label}
			header={(trigger) => (
				<div className="flex items-center gap-1">
					{trigger}
					{copyable && (
						<Button
							type="button"
							variant="ghost"
							size="icon-xs"
							aria-label={`Copy ${label}`}
							onClick={() => copyText(text, "Could not copy the JSON")}
						>
							<Copy />
						</Button>
					)}
				</div>
			)}
		>
			<JsonView label={label} value={text} />
		</Disclosure>
	);
}
