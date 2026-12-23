import type { Locator } from "@playwright/test";
import { expect } from "../src/fixtures.ts";
import { openReply, type SceneContext, scene } from "../src/scene.ts";

function mermaid(code: string): string {
	return `\`\`\`mermaid\n${code}\n\`\`\``;
}

const FLOWCHART = mermaid(`flowchart TD
  A[質問を送る] --> B{ツールを使う?}
  B -->|Yes| C[Run the tools]
  B -->|No| D[Reply]
  C --> D
  subgraph Server
    C
    D
  end`);

const SEQUENCE = mermaid(`sequenceDiagram
  participant W as Web
  participant S as Server
  participant L as LLM
  W->>S: POST /messages
  S->>L: Request
  loop Until the end
    L-->>S: Chunk
    S-->>W: Event
  end
  Note over W,S: 会話を取り直す`);

// Opens a reply with the diagrams and returns it once they are drawn.
async function openDiagrams(
	context: SceneContext,
	diagrams: readonly string[],
): Promise<Locator> {
	const { message } = await openReply(
		context,
		`Before.\n\n${diagrams.join("\n\n")}\n\nAfter.`,
	);
	await expect(message.locator("[data-mermaid-diagram] svg")).toHaveCount(
		diagrams.length,
	);
	return message;
}

async function scrollToEnds(message: Locator): Promise<void> {
	for (const diagram of await message.locator("[data-mermaid-diagram]").all()) {
		await diagram.evaluate((e) => e.scrollTo({ left: e.scrollWidth }));
	}
}

scene(
	"diagrams",
	{
		checks: [
			"Every label of the flowchart and the sequence diagram is readable on what is behind it, those on edges and in the note too, and none is cut off (in narrow, the sequence diagram is cut at its block's edge, and the end image shows the rest).",
			"Lines, arrow heads and frames are visible against the background.",
			"The diagram's colors go with the app's: no bright area in dark, no dark area in light.",
			"The diagrams stay within their blocks.",
		],
	},
	async (context) => {
		const message = await openDiagrams(context, [FLOWCHART, SEQUENCE]);
		await context.shot("", { of: message });
		if (context.view.endsWith("narrow")) {
			await scrollToEnds(message);
			await context.shot("end", { of: message });
		}
	},
);

const LARGE = mermaid(
	[
		"flowchart LR",
		...Array.from(
			{ length: 12 },
			(_, i) =>
				`  N${i}[Step ${i + 1} of the work] --> N${i + 1}[Step ${i + 2} of the work]`,
		),
	].join("\n"),
);

const LARGE_SEQUENCE = mermaid(
	[
		"sequenceDiagram",
		...Array.from(
			{ length: 9 },
			(_, i) => `  Service ${i + 1}->>Service ${i + 2}: Forwards the request`,
		),
	].join("\n"),
);

const LARGE_GANTT = mermaid(`gantt
  title Release plan
  dateFormat YYYY-MM-DD
  section Server
    Design the storage :a1, 2026-01-01, 30d
    Write the API      :a2, after a1, 40d
  section Web
    Draw the pages     :b1, 2026-01-20, 35d
    Test the release   :after a2, 20d`);

scene(
	"large-diagrams",
	{
		checks: [
			"The labels of the wide flowchart, of the wide sequence diagram and of the Gantt chart are large enough to read.",
			"A diagram wider than its block is cut at the block's edge, not drawn over it, and its end is shown after scrolling it.",
		],
		views: ["light-wide", "dark-narrow"],
	},
	async (context) => {
		const message = await openDiagrams(context, [
			LARGE,
			LARGE_SEQUENCE,
			LARGE_GANTT,
		]);
		await context.shot("start", { of: message });
		await scrollToEnds(message);
		await context.shot("end", { of: message });
	},
);

scene(
	"blocked-image",
	{
		checks: [
			"The node whose image is blocked keeps its label and its place, and the arrow from it reaches the next node.",
			"The place of the image does not look like a drawing error (stray marks, overlapping text).",
		],
		views: ["light-wide", "dark-wide"],
	},
	async (context) => {
		const url = context.site.directUrl("/node.svg");
		const message = await openDiagrams(context, [
			mermaid(`flowchart TD
  A@{ img: "${url}", label: "Pictured", pos: "b", w: 60, h: 60, constraint: "on" }
  A --> B[Finish]`),
		]);
		await context.shot("", { of: message });
	},
);
