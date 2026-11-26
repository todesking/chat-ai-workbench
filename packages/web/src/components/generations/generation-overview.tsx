import type { GenerationSettings } from "@caw/core/settings";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import type { GenerationSnapshot } from "../../lib/api-types.ts";
import {
	conversationLink,
	displayedSettings,
	formatElapsed,
	formatTimestamp,
	presetLabel,
	type StepRow,
	stepRows,
	usageEntries,
} from "../../lib/generation-details.ts";
import { presetsQuery } from "../../lib/queries.ts";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "../ui/table.tsx";
import { CollapsibleJson, JsonView, Status } from "./json-view.tsx";

export type GenerationData = Omit<GenerationSnapshot, "settings"> & {
	settings: GenerationSettings;
};

function Block({ title, children }: { title: string; children: ReactNode }) {
	return (
		<section aria-label={title} className="flex flex-col gap-2">
			<h3 className="text-xs font-semibold text-muted-foreground">{title}</h3>
			{children}
		</section>
	);
}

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

function Attempts({ attempts }: { attempts: GenerationData["attempts"] }) {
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
						<TableCell className="break-words whitespace-normal">
							{attempt.error ?? "-"}
						</TableCell>
					</TableRow>
				))}
			</TableBody>
		</Table>
	);
}

function Steps({ rows }: { rows: StepRow[] }) {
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
					<TableRow key={row.number}>
						<TableCell>{row.number}</TableCell>
						<TableCell>{row.started}</TableCell>
						<TableCell>{row.duration}</TableCell>
						<TableCell>{row.finishReason}</TableCell>
						<TableCell>{row.tokens}</TableCell>
						<TableCell>{row.attempts}</TableCell>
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

export function GenerationOverview({
	generation: g,
}: {
	generation: GenerationData;
}) {
	const presets = useQuery(presetsQuery);
	const usage = usageEntries(g.usage);
	const link = conversationLink(g);
	const settings = displayedSettings(g.settings);
	const steps = stepRows(g.steps, g.startedAt);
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
					["Status", g.status],
					["Purpose", g.purpose],
					["Provider / model", `${g.provider} / ${g.model}`],
					["Preset", presetLabel(g.presetId, presets.data) ?? "None"],
					["Started", formatTimestamp(g.startedAt)],
					["Duration", formatElapsed(g.startedAt, g.finishedAt)],
					["Finish reason", g.finishReason ?? "-"],
					[
						"Conversation",
						<Link
							key="link"
							to="/c/$conversationId"
							params={{ conversationId: link.conversationId }}
							search={link.search}
							className="text-primary underline-offset-4 hover:underline"
						>
							{g.messageId === null ? "Open conversation" : "Open message"}
						</Link>,
					],
				]}
			/>
			<Block title="Usage">
				{usage.length === 0 ? (
					<Status>Not reported.</Status>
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
					{g.error.details !== undefined && (
						<CollapsibleJson label="Error details" value={g.error.details} />
					)}
				</Block>
			)}
			{steps !== null && (
				<Block title="Steps">
					<Steps rows={steps} />
				</Block>
			)}
			{g.attempts.length > 0 && (
				<Block title="Attempts">
					<Attempts attempts={g.attempts} />
				</Block>
			)}
			<Block title="Settings">
				{Object.keys(settings).length === 0 ? (
					<Status>No parameters, provider options or extra body.</Status>
				) : (
					<JsonView label="Settings JSON" value={settings} />
				)}
			</Block>
			<Block title="Provider">
				<Fields
					items={[
						["Type", g.providerSnapshot.type],
						["Base URL", g.providerSnapshot.baseURL ?? "Default"],
					]}
				/>
			</Block>
			<CollapsibleJson label="Snapshot JSON" value={g} copyable />
		</div>
	);
}
