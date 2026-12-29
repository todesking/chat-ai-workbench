import { sendAside } from "../src/api.ts";
import { expect } from "../src/fixtures.ts";
import { openReply, scene } from "../src/scene.ts";
import { assistantMessages, send } from "../src/ui.ts";

const PROSE = `# A heading of level one

A paragraph with \`inline code\`, a [link](https://example.com/), *emphasis* and **strong** text that is long enough to wrap onto a second line on a wide screen as well as on a narrow one.

## A heading of level two

- An item with \`packages/core/src/llm/drivers\` in it
- An item with a list
  1. First
  2. Second, long enough to wrap onto the next line under its own text and not under its number

### A heading of level three

> A quote with \`code\` in it.

| Name | Kind | What it does |
| --- | --- | ---: |
| \`web_fetch\` | tool | Fetches a page and extracts its text |
| \`kagi_search\` | tool | 検索して結果を返す |

\`\`\`ts
// Adds the usage of the steps.
export async function total(steps: Step[]): Promise<number> {
	const counts = steps.map((step) => step.usage?.tokens ?? 0);
	return counts.reduce((sum, count) => sum + count, 0); // "none" is 0, whatever the provider returned
}
\`\`\`

\`\`\`
plain text without a language
\`\`\`

---

The last paragraph.
`;

scene(
	"prose",
	{
		checks: [
			"Headings, lists, the quote and the paragraphs are told apart by size, weight, indent and spacing.",
			"The background of inline code is light enough to read the code on, in both color schemes.",
			"The table has visible borders and a header row, and its cells do not overlap or get cut off.",
			"The code block is highlighted with colors readable on its background: a light theme in light, a dark theme in dark.",
			"Nothing overflows the reply; a long line of code is cut at the block's edge.",
		],
	},
	async (context) => {
		const { message } = await openReply(context, PROSE);
		await context.shot("", { of: message });
	},
);

const EMPHASIS = `### 日本語

- 山田**「こんにちは」**と言った。
- これは**強調（かっこ付き）**です。続きの文章。
- **「見出し」：**本文がすぐに続く。
- 値は~~「古い値」~~新しい値になった。
- 日本語の*斜体「かぎ括弧」*の部分。
- **重要な\`code\`**の説明。

### English

- Some **bold**, *italic*, ***both*** and ~~struck~~ words.
- Not emphasis: snake_case_name, 2 * 3 * 4, a**b**c is bold inside a word, 5 ** 2.
- A **bold phrase (with parentheses).** Then plain text.
`;

scene(
	"emphasis",
	{
		checks: [
			"In each Japanese item the marked words are bold, slanted or struck through, with no * or ~ left as text.",
			"In the English items the marked words are emphasized, and only 'snake_case_name', '2 * 3 * 4' and '5 ** 2' keep their characters.",
			"Bold Japanese text is clearly heavier than the text around it.",
		],
		views: ["light-wide", "dark-narrow"],
	},
	async (context) => {
		const { message } = await openReply(context, EMPHASIS);
		await context.shot("", { of: message });
	},
);

const LONG_FORMULA = String.raw`\mathcal{L}(\theta) = -\frac{1}{N} \sum_{i=1}^{N} \left[ y_i \log \sigma\left(\theta^\top x_i\right) + (1 - y_i) \log\left(1 - \sigma\left(\theta^\top x_i\right)\right) \right] + \frac{\lambda}{2} \lVert \theta \rVert_2^2 + \gamma \sum_{j=1}^{d} \left| \theta_j \right| + \sum_{k=1}^{K} \frac{w_k}{1 + \exp(-z_k)} + \int_{-\infty}^{\infty} e^{-x^2} \, dx`;

const MATH = String.raw`Inline with \(U_{\mathrm{sign}}^\top\), \(\sqrt{a^2 - x^2}\), \(\frac{a}{b}\) and $$E = mc^2$$ in a sentence.

\[
\int_{0}^{a} \sqrt{a^2 - x^2} \, dx = \frac{\pi a^2}{4}, \qquad x = \frac{-b \pm \sqrt{b^2 - 4ac}}{2a}
\]

$$
\boxed{U_{\mathrm{sign}}^\top V = \sum_{k=1}^{n} \sigma_k}
$$

$$
A = \begin{pmatrix} 1 & 2 \\ 3 & 4 \end{pmatrix}, \quad f(x) = \begin{cases} x & x \ge 0 \\ -x & x < 0 \end{cases}
$$
`;

scene(
	"math",
	{
		checks: [
			"Math is set in KaTeX's serif italic font, not the font of the text, and no TeX source is shown.",
			"The bars of fractions and the lines over square roots are complete and visible.",
			"The subscript 'sign' and the superscript ⊤ of U, and the exponents under the roots, are small and at their places without touching other characters.",
			"The frame of the boxed formula is closed on its four sides and does not cross the formula.",
			"The top and the bottom of the integral sign and its limits are not cut off.",
			"The matrix's parentheses and the brace of the cases are as high as their rows.",
		],
	},
	async (context) => {
		const { message } = await openReply(context, MATH);
		await context.shot("", { of: message, zoom: true });
	},
);

scene(
	"long-math",
	{
		checks: [
			"The long formula stays on one line within the reply's width, cut at its edge.",
			"Scrolled to its end, the formula shows its last part (dx), whole.",
			"No vertical scrollbar appears on it, and its top and bottom are not cut off.",
		],
		views: ["light-wide", "dark-narrow"],
	},
	async (context) => {
		const { message } = await openReply(
			context,
			`Before it.\n\n\\[\n${LONG_FORMULA}\n\\]\n\nAfter it.`,
		);
		const formula = message.locator(".katex-display");
		await context.shot("start", { of: message });
		await formula.evaluate((e) => e.scrollTo({ left: e.scrollWidth }));
		await context.shot("end", { of: message });
	},
);

scene(
	"streaming-math",
	{
		checks: [
			"While the formula is open, only its own source looks unfinished; the text before it is as usual.",
			"Once closed, the formula is drawn whole and the text after it follows as usual.",
		],
		views: ["light-wide"],
	},
	async ({ page, llm, shot }) => {
		const reply = llm.replyStream();
		await page.goto("/");
		await send(page, "Integrate it");
		const message = assistantMessages(page).first();
		await reply.send(
			"The area is:\n\n\\[\n\\int_{0}^{a} \\sqrt{a^2 - x^2} \\, dx = \\frac{\\pi",
		);
		await expect(message).toContainText("pi");
		await shot("open", { of: message });
		await reply.send(" a^2}{4}\n\\]\n\nThat is a quarter of the circle.");
		await expect(message.locator(".katex-display")).toBeVisible();
		await expect(message).toContainText("quarter of the circle");
		await shot("closed", { of: message });
		await reply.finish();
	},
);

const TABLE_WITH_TAGS = `| Plan | Notes |
| --- | --- |
| First | Costs <strong>much less money</strong> now<br>and later<br>**too** |
| Second | One line |
| <strong>第三案</strong> | 1 行目<br>2 行目 |
`;

scene(
	"table-with-tags",
	{
		checks: [
			"The cells break lines at <br> and show the <strong> text in bold, with no tags left as text.",
			"The table keeps its borders and alignment with cells of several lines.",
			"The aside's mark covers only 'less money', the end of the bold text, which stays bold and readable on the mark's color.",
		],
	},
	async (context) => {
		const { message } = await openReply(context, TABLE_WITH_TAGS, {
			prepare: async ({ conversationId, replyId }) => {
				context.llm.reply("An answer.");
				await sendAside(
					context.api,
					conversationId,
					replyId,
					"less money",
					"How much?",
				);
			},
		});
		await expect(message.locator("mark")).toHaveText("less money");
		await context.shot("", { of: message });
	},
);

const LONG_CODE = [
	"```ts",
	"// Adds the usage of the steps.",
	'const message = "The ferries leave the harbour in the morning and in the afternoon, and their number changes with the wind.";',
	`const digest = "${"0123456789abcdef".repeat(8)}";`,
	"```",
].join("\n");

scene(
	"code-wrap",
	{
		checks: [
			"In each code block the language and the buttons are on one heading row, with nothing cut off or overlapping.",
			"In the image wrapped, the wrap button of the first block has a background that tells it is pressed, unlike that of the second block.",
			"In the image wrapped, the first block shows its long lines whole on several lines within its edges, and the second still cuts them at its edge.",
			"The first block, in an aside's mark, keeps its frame around the whole block, with the button of the aside in its heading.",
		],
	},
	async (context) => {
		const { page } = context;
		const { message } = await openReply(
			context,
			`${LONG_CODE}\n\n${LONG_CODE}`,
			{
				prepare: async ({ conversationId, replyId }) => {
					context.llm.reply("An answer.");
					await sendAside(
						context.api,
						conversationId,
						replyId,
						"Adds the usage",
						"What is it?",
					);
				},
			},
		);
		await expect(
			message.getByRole("button", { name: "Aside: Adds the usage" }),
		).toBeVisible();
		await context.shot("unwrapped", { of: message, zoom: true });
		const wrap = message.getByRole("button", { name: "Wrap lines" }).first();
		await wrap.click();
		await expect(wrap).toHaveAttribute("aria-pressed", "true");
		// Leaves only the pressed look, without that of the pointer and focus.
		await wrap.blur();
		await page.mouse.move(0, 0);
		await context.shot("wrapped", { of: message, zoom: true });
	},
);
