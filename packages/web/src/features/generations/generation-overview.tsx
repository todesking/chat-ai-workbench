import {
	type GenerationSettings,
	getPresetStatus,
	type Preset,
} from "@caw/shared";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { presetsQuery, providersQuery } from "../../api/queries.ts";
import type { GenerationSnapshot, LlmCall } from "../../api/types.ts";
import {
	CollapsibleJson,
	JsonView,
} from "../../components/common/json-view.tsx";
import { Placeholder } from "../../components/common/page.tsx";
import { TextLink } from "../../components/common/text-link.tsx";
import { Button } from "../../components/ui/button.tsx";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "../../components/ui/table.tsx";
import { formatTimestamp } from "../../lib/format.ts";
import { providerLabel } from "../../lib/provider-names.ts";
import { Block } from "./block.tsx";
import {
	conversationLink,
	displayedSettings,
	formatElapsed,
	prefetchFailures,
	presetLabel,
	type StepRow,
	stepRows,
	type ToolOptionsRow,
	toolOptionsRows,
	usageEntries,
} from "./generation-details.ts";
import { GENERATION_STATUS, PURPOSE_LABELS } from "./generation-status.ts";
import { ProjectContextView } from "./project-context.tsx";
import { rowClick } from "./row-click.ts";

export type GenerationData = Omit<GenerationSnapshot, "settings"> & {
	settings: GenerationSettings;
};

type Field = [label: string, value: ReactNode];

function Fields({ items }: { items: Field[] }) {
	return (
		<dl className="flex flex-col gap-1 text-sm">
			{items.map(([label, value]) => (
				<div key={label} className="flex gap-4">
					<dt className="w-36 shrink-0 text-muted-foreground">{label}</dt>
					<dd className="min-w-0 break-words">{value}</dd>
				</div>
			))}
		</dl>
	);
}

function Attempts({ attempts }: { attempts: LlmCall["attempts"] }) {
	return (
		<Table aria-label="Attempts">
			<TableHeader>
				<TableRow>
					<TableHead>#</TableHead>
					<TableHead>Started</TableHead>
					<TableHead>Duration</TableHead>
					<TableHead>HTTP status</TableHead>
					<TableHead>Error</TableHead>
				</TableRow>
			</TableHeader>
			<TableBody>
				{attempts.map((attempt, index) => (
					// Attempts are only appended.
					// biome-ignore lint/suspicious/noArrayIndexKey: see above
					<TableRow key={index}>
						<TableCell>{index + 1}</TableCell>
						<TableCell>{formatTimestamp(attempt.startedAt)}</TableCell>
						<TableCell>
							{formatElapsed(attempt.startedAt, attempt.finishedAt)}
						</TableCell>
						<TableCell>{attempt.status ?? "-"}</TableCell>
						<TableCell className="whitespace-normal">
							{/* As wide as the text up to a limit, which holds the column
							    open, and as the column when that is wider. */}
							<div className="w-max max-w-48 min-w-full wrap-anywhere">
								{attempt.error ?? "-"}
							</div>
						</TableCell>
					</TableRow>
				))}
			</TableBody>
		</Table>
	);
}

// A row opens its step in Steps; keyboard users open it through the button in
// its first cell.
function Steps({
	rows,
	onOpenStep,
}: {
	rows: StepRow[];
	onOpenStep: (number: number) => void;
}) {
	return (
		<Table aria-label="Steps">
			<TableHeader>
				<TableRow>
					<TableHead>#</TableHead>
					<TableHead>Started</TableHead>
					<TableHead>Duration</TableHead>
					<TableHead>Finish reason</TableHead>
					<TableHead>Tokens (in / out)</TableHead>
					<TableHead>Attempts</TableHead>
					<TableHead>Tools</TableHead>
				</TableRow>
			</TableHeader>
			<TableBody>
				{rows.map((row) => (
					<TableRow
						key={row.number}
						className="cursor-pointer"
						onClick={rowClick(() => onOpenStep(row.number))}
					>
						<TableCell>
							<Button
								type="button"
								variant="link"
								size="xs"
								className="h-auto p-0"
								aria-label={`Open step ${row.number}`}
								onClick={() => onOpenStep(row.number)}
							>
								{row.number}
							</Button>
							{row.kind === "prefetch" && (
								<span className="ml-2 text-xs text-muted-foreground">
									URL prefetch
								</span>
							)}
						</TableCell>
						<TableCell>{row.started}</TableCell>
						<TableCell>{row.duration}</TableCell>
						<TableCell>{row.kind === "llm" && row.finishReason}</TableCell>
						<TableCell>{row.kind === "llm" && row.tokens}</TableCell>
						<TableCell>{row.kind === "llm" && row.attempts}</TableCell>
						<TableCell>
							{row.tools.length === 0 ? (
								"-"
							) : (
								<ul aria-label={`Tools of step ${row.number}`}>
									{row.tools.map((tool) => (
										<li key={tool.key} className="flex items-center gap-2">
											<span className="font-mono text-xs">{tool.name}</span>
											{tool.isError && (
												<span className="text-xs font-medium text-destructive">
													Error
												</span>
											)}
											<span className="text-xs text-muted-foreground">
												{tool.duration}
											</span>
										</li>
									))}
								</ul>
							)}
						</TableCell>
					</TableRow>
				))}
			</TableBody>
		</Table>
	);
}

function ToolOptions({ rows }: { rows: ToolOptionsRow[] }) {
	if (rows.length === 0) {
		return <Placeholder>No tools were enabled.</Placeholder>;
	}
	return (
		<div className="flex flex-col gap-3">
			{rows.map((row) => (
				<section
					key={row.name}
					aria-label={`${row.name} options`}
					className="flex flex-col gap-1"
				>
					<h4 className="font-mono text-xs font-medium">{row.name}</h4>
					{row.options.length === 0 ? (
						<Placeholder>No options.</Placeholder>
					) : (
						<Fields
							items={row.options.map(({ key, value }) => [
								key,
								<code key={key} className="font-mono text-xs">
									{value}
								</code>,
							])}
						/>
					)}
				</section>
			))}
		</div>
	);
}

// The preset's name, marked when the settings differ from its current values.
function PresetField({
	settings,
	presetId,
	presets,
	onViewDiff,
}: {
	settings: GenerationSettings;
	presetId: string | null;
	presets: Preset[] | undefined;
	onViewDiff: () => void;
}) {
	const label = presetLabel(presetId, presets) ?? "None";
	if (
		presets === undefined ||
		getPresetStatus(settings, presets).kind !== "modified"
	) {
		return label;
	}
	return (
		<span className="flex flex-wrap items-center gap-2">
			{label}
			<span className="text-xs font-medium text-warning">Modified</span>
			<Button type="button" variant="outline" size="xs" onClick={onViewDiff}>
				View diff
			</Button>
		</span>
	);
}

export function GenerationOverview({
	generation: g,
	onViewPresetDiff,
	onOpenStep,
}: {
	generation: GenerationData;
	onViewPresetDiff: () => void;
	onOpenStep: (number: number) => void;
}) {
	const presets = useQuery(presetsQuery);
	const providers = useQuery(providersQuery);
	const providerName = providerLabel(
		g.provider,
		providers.data,
		g.providerSnapshot,
	);
	const status = GENERATION_STATUS[g.status];
	const usage = usageEntries(g.usage);
	const link = conversationLink(g);
	const settings = displayedSettings(g.settings);
	const steps = stepRows(g);
	const toolOptions = toolOptionsRows(g.toolOptions);
	const failures = prefetchFailures(g.error);
	const attempts = g.llmCalls.flatMap((call) => call.attempts);
	const errorFields: Field[] =
		g.error === null
			? []
			: [
					["Code", g.error.code],
					["Message", g.error.message],
				];
	if (g.error?.status !== undefined) {
		errorFields.push(["HTTP status", g.error.status]);
	}
	return (
		<div className="flex flex-col gap-5">
			<Fields
				items={[
					[
						"Status",
						<span key="status" className={status.className}>
							{status.label}
						</span>,
					],
					["Purpose", PURPOSE_LABELS[g.purpose]],
					["Provider / model", `${providerName} / ${g.model}`],
					[
						"Preset",
						<PresetField
							key="preset"
							settings={g.settings}
							presetId={g.presetId}
							presets={presets.data}
							onViewDiff={onViewPresetDiff}
						/>,
					],
					["Started", formatTimestamp(g.startedAt)],
					["Duration", formatElapsed(g.startedAt, g.finishedAt)],
					["Finish reason", g.finishReason ?? "-"],
					[
						"Conversation",
						<TextLink key="link">
							<Link
								to="/c/$conversationId"
								params={{ conversationId: link.conversationId }}
								search={link.search}
							>
								{g.messageId === null ? "Open conversation" : "Open message"}
							</Link>
						</TextLink>,
					],
				]}
			/>
			<Block title="Usage">
				{usage.length === 0 ? (
					<Placeholder>Not reported.</Placeholder>
				) : (
					<Fields
						items={usage.map(({ label, value }) => [
							label,
							value.toLocaleString(),
						])}
					/>
				)}
			</Block>
			{g.error !== null && (
				<Block title="Error">
					<Fields items={errorFields} />
					{failures !== null && (
						<ul aria-label="Failed URLs" className="flex flex-col gap-1">
							{failures.map((failure) => (
								<li key={failure.url} className="text-sm break-words">
									<span className="font-mono text-xs">{failure.url}</span>{" "}
									<span className="text-destructive">{failure.code}</span>
								</li>
							))}
						</ul>
					)}
					{g.error.details !== undefined && (
						<CollapsibleJson label="Error details" value={g.error.details} />
					)}
				</Block>
			)}
			{steps !== null && (
				<Block title="Steps">
					<Steps rows={steps} onOpenStep={onOpenStep} />
				</Block>
			)}
			{attempts.length > 0 && (
				<Block title="Attempts">
					<Attempts attempts={attempts} />
				</Block>
			)}
			<Block title="Settings">
				{Object.keys(settings).length === 0 ? (
					<Placeholder>
						No parameters, provider options or extra body.
					</Placeholder>
				) : (
					<JsonView label="Settings JSON" value={settings} />
				)}
			</Block>
			{g.projectContext !== null && (
				<Block title="Project">
					<ProjectContextView context={g.projectContext} />
				</Block>
			)}
			{toolOptions !== null && (
				<Block title="Tool options">
					<ToolOptions rows={toolOptions} />
				</Block>
			)}
			<Block title="Provider">
				<Fields
					items={[
						["ID", g.provider],
						["Type", g.providerSnapshot.type],
						["Base URL", g.providerSnapshot.baseURL ?? "Default"],
					]}
				/>
			</Block>
			<CollapsibleJson label="Snapshot JSON" value={g} copyable />
		</div>
	);
}
