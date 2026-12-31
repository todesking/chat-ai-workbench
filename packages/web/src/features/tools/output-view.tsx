import { cn } from "cn";
import { JsonView } from "../../components/common/json-view.tsx";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "../../components/ui/table.tsx";
import { type OutputShape, outputShape } from "./output-shape.ts";
import { UrlLink } from "./url-link.tsx";

const NAME = "h-auto text-muted-foreground";

// A nested table's rows take the place of the cell's own padding, so that its
// first row is level with the name it belongs to.
function cellClass(nested: boolean, content?: OutputShape | null): string {
	return cn(
		"px-2 py-1.5 align-top whitespace-normal",
		nested ? "first:pl-0 last:pr-0" : "first:pl-3 last:pr-3",
		content && isTable(content) && "py-0",
	);
}

function isTable(shape: OutputShape): boolean {
	return shape.kind === "fields" || shape.kind === "rows";
}

// Stays on one line. Other texts wrap, but not to less than a readable width:
// the table scrolls instead. Texts in other scripts may have wider characters.
const SHORT_TEXT = /^[ -~]{0,20}$/;
// Gets the widest column of a table, rather than names and IDs beside it.
const LONG_TEXT_LENGTH = 150;

function textClass(text: string, inColumn: boolean): string {
	if (SHORT_TEXT.test(text)) return "whitespace-pre";
	return cn(
		"wrap-anywhere whitespace-pre-wrap",
		inColumn && text.length > LONG_TEXT_LENGTH ? "min-w-48" : "min-w-24",
	);
}

function Name({ children }: { children: string }) {
	return <div className="w-max max-w-40 wrap-anywhere">{children}</div>;
}

function ShapeView({
	shape,
	nested = true,
	inColumn = false,
}: {
	shape: OutputShape;
	nested?: boolean;
	inColumn?: boolean;
}) {
	const row = nested ? "hover:bg-transparent" : undefined;
	switch (shape.kind) {
		case "text":
			return (
				<div className={textClass(shape.text, inColumn)}>{shape.text}</div>
			);
		case "url":
			return (
				<div className={textClass(shape.url, inColumn)}>
					<UrlLink url={shape.url} />
				</div>
			);
		case "literal":
			return (
				<div
					className={cn(
						"font-mono text-muted-foreground",
						textClass(shape.text, inColumn),
					)}
				>
					{shape.text}
				</div>
			);
		case "json":
			return (
				<pre className="min-w-24 rounded-md bg-code-background p-2 font-mono wrap-anywhere whitespace-pre-wrap">
					{shape.text}
				</pre>
			);
		case "list":
			return (
				<ul className="list-disc space-y-1 pl-4">
					{shape.items.map((item, index) => (
						// A recorded result never changes.
						// biome-ignore lint/suspicious/noArrayIndexKey: see above
						<li key={index}>
							<ShapeView shape={item} />
						</li>
					))}
				</ul>
			);
		case "fields":
			return (
				<Table className="text-xs">
					<TableBody>
						{shape.fields.map(({ name, value }) => (
							<TableRow key={name} className={row}>
								{/* The values get the width the names leave. */}
								<TableHead
									scope="row"
									className={cn(cellClass(nested), NAME, "w-px")}
								>
									<Name>{name}</Name>
								</TableHead>
								<TableCell className={cellClass(nested, value)}>
									<ShapeView shape={value} />
								</TableCell>
							</TableRow>
						))}
					</TableBody>
				</Table>
			);
		case "rows":
			return (
				<Table className="text-xs">
					<TableHeader>
						<TableRow className={row}>
							{/* On the cells, as the table around takes it from the row. */}
							{shape.columns.map((column) => (
								<TableHead
									key={column}
									scope="col"
									className={cn(cellClass(nested), NAME, "border-b")}
								>
									<Name>{column}</Name>
								</TableHead>
							))}
						</TableRow>
					</TableHeader>
					<TableBody>
						{shape.rows.map((cells, index) => (
							// biome-ignore lint/suspicious/noArrayIndexKey: as for lists
							<TableRow key={index} className={row}>
								{cells.map((cell, column) => (
									<TableCell
										key={shape.columns[column]}
										className={cellClass(nested, cell)}
									>
										{cell !== null && <ShapeView shape={cell} inColumn />}
									</TableCell>
								))}
							</TableRow>
						))}
					</TableBody>
				</Table>
			);
	}
}

// A tool's output as tables and lists, whatever the tool. Texts are shown as
// they are, but for citation markers, and not as Markdown or HTML.
export function OutputView({
	value,
	label,
}: {
	value: unknown;
	label: string;
}) {
	const shape = outputShape(value);
	if (shape.kind === "json") return <JsonView label={label} value={value} />;
	return (
		<section
			aria-label={label}
			className={cn(
				"overflow-hidden rounded-md border border-border text-xs",
				!isTable(shape) && "p-3",
			)}
		>
			<ShapeView shape={shape} nested={false} />
		</section>
	);
}
