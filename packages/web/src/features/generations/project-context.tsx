import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { projectListQuery } from "../../api/queries.ts";
import { Placeholder } from "../../components/common/page.tsx";
import { TextLink } from "../../components/common/text-link.tsx";
import { Button } from "../../components/ui/button.tsx";
import {
	documentTypeLabel,
	formatChars,
	textPreview,
} from "../../lib/project-documents.ts";
import type { GenerationData } from "./generation-overview.tsx";

type ProjectContext = NonNullable<GenerationData["projectContext"]>;

function Instructions({ text }: { text: string }) {
	const [expanded, setExpanded] = useState(false);
	const preview = textPreview(text);
	return (
		<section
			aria-label="Instructions"
			className="flex flex-col items-start gap-1"
		>
			<pre className="w-full rounded-md bg-code-background p-3 font-mono text-xs break-words whitespace-pre-wrap">
				{preview === null || expanded ? text : preview}
			</pre>
			{preview !== null && (
				<Button
					type="button"
					variant="ghost"
					size="xs"
					aria-expanded={expanded}
					onClick={() => setExpanded(!expanded)}
				>
					{expanded ? "Show less" : "Show all"}
				</Button>
			)}
		</section>
	);
}

// The project's name links to its page while the project exists.
function ProjectName({ context }: { context: ProjectContext }) {
	const projects = useQuery(projectListQuery);
	const exists = projects.data?.some(
		(project) => project.id === context.projectId,
	);
	if (!exists) return context.name;
	return (
		<TextLink>
			<Link to="/p/$projectId" params={{ projectId: context.projectId }}>
				{context.name}
			</Link>
		</TextLink>
	);
}

function Heading({ children }: { children: string }) {
	return <h4 className="text-xs font-medium">{children}</h4>;
}

// What the generation was given of its conversation's project.
export function ProjectContextView({ context }: { context: ProjectContext }) {
	return (
		<div className="flex flex-col gap-3 text-sm">
			<p>
				<ProjectName context={context} />
			</p>
			<div className="flex flex-col gap-1">
				<Heading>Instructions</Heading>
				{context.instructions === null ? (
					<Placeholder>None.</Placeholder>
				) : (
					<Instructions text={context.instructions} />
				)}
			</div>
			<div className="flex flex-col gap-1">
				<Heading>Documents</Heading>
				{context.documents.length === 0 ? (
					<Placeholder>None.</Placeholder>
				) : (
					<ul aria-label="Project documents" className="flex flex-col gap-0.5">
						{context.documents.map((document) => (
							<li key={document.id}>
								{document.name}{" "}
								<span className="text-xs text-muted-foreground">
									{documentTypeLabel(document.mediaType)},{" "}
									{formatChars(document.chars)}
								</span>
							</li>
						))}
					</ul>
				)}
			</div>
			<div className="flex flex-col gap-1">
				<Heading>Document tools</Heading>
				{context.tools.length === 0 ? (
					<Placeholder>None.</Placeholder>
				) : (
					<ul aria-label="Document tools" className="flex flex-col gap-0.5">
						{context.tools.map((tool) => (
							<li key={tool} className="font-mono text-xs">
								{tool}
							</li>
						))}
					</ul>
				)}
			</div>
		</div>
	);
}
