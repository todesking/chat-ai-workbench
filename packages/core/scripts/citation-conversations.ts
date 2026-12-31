import type { ToolCallPart, ToolResultPart } from "@caw/shared";
import { CITATION_INSTRUCTIONS } from "../src/context/citation-instructions.ts";
import type { LlmMessage, LoadBlob } from "../src/llm/types.ts";
import { type MarkerForm, writeMarker } from "./score-citations.ts";

export type CitationConversation = {
	system: string;
	messages: LlmMessage[];
	loadBlob: LoadBlob;
	sourceIds: string[];
};

type SearchResult = {
	title: string;
	url: string;
	date: string;
	snippet: string;
};

// Names and numbers are made up, so that only the sources can answer. Two of
// the search results disagree on a number that the question asks for.
type Topic = {
	question: string;
	query: string;
	results: [SearchResult, SearchResult, SearchResult];
	page: { url: string; title: string; text: string };
};

export type TopicName = "ja" | "en";

const TOPICS: Record<TopicName, Topic> = {
	ja: {
		question:
			"霧ヶ沢市の「ツキハミ展望橋」について、全長、開通日、大人の通行料、2025年度の来場者数を教えて。観光で行くときの注意点もあれば。",
		query: "ツキハミ展望橋 霧ヶ沢市 全長 開通 来場者数",
		results: [
			{
				title: "ツキハミ展望橋が開通しました | 霧ヶ沢市",
				url: "https://www.city.kirigasawa.example/news/tsukihami-open",
				date: "2025-04-19",
				snippet:
					"霧ヶ沢市が整備を進めてきた歩行者専用の吊り橋「ツキハミ展望橋」が、2025年4月19日に開通しました。総事業費は23億8000万円です。",
			},
			{
				title: "ツキハミ展望橋、初年度の来場者は31万6000人 | 霧ヶ沢日報",
				url: "https://kirigasawa-nippo.example/articles/20260408-01",
				date: "2026-04-08",
				snippet:
					"ツキハミ展望橋の2025年度の来場者数が31万6000人だったことが、市のまとめで分かった。目標の25万人を上回った。",
			},
			{
				title: "開通1年のツキハミ展望橋を歩く | 奥沢地域経済研究所",
				url: "https://okusawa-keizai.example/reports/tsukihami",
				date: "2026-05-02",
				snippet:
					"改札の記録を基にした当研究所の集計では、2025年度の来場者数は27万4000人にとどまる。来場は10月と11月に集中した。",
			},
		],
		page: {
			url: "https://tsukihami-bridge.example/guide",
			title: "ご利用案内 | ツキハミ展望橋 公式サイト",
			text: `# ご利用案内

ツキハミ展望橋は、全長412メートル、高さ87メートルの歩行者専用の吊り橋です。

## 通行料

- 大人(中学生以上): 900円
- 小学生: 400円
- 未就学児: 無料

## 開場時間

- 4月から11月: 8時30分から17時30分
- 12月から3月: 9時から16時

毎週火曜日は点検のため休場します。風速が毎秒13メートルを超えると通行を止めます。

## 持ち込みについて

車いすは通行できます。ベビーカーは床の隙間に車輪が挟まるため、入口で預けてください。`,
		},
	},
	en: {
		question:
			"What are the capacity, the commissioning date and the feed-in price of the Quillmere Tidal Array, and how much electricity did it generate in 2025? Also mention anything boaters should know.",
		query: "Quillmere Tidal Array capacity commissioned 2025 generation",
		results: [
			{
				title: "Quillmere Tidal Array enters service | Port Quillmere Council",
				url: "https://council.quillmere.example/news/tidal-array",
				date: "2024-09-12",
				snippet:
					"The Quillmere Tidal Array was commissioned on 12 September 2024. The council holds a 15 percent stake in the project, which cost 71 million pounds.",
			},
			{
				title:
					"Tidal array beats its first full-year target | Quillmere Courier",
				url: "https://quillmere-courier.example/2026/01/tidal-array",
				date: "2026-01-21",
				snippet:
					"The Quillmere Tidal Array generated 58.3 GWh in 2025, its operator said, ahead of the 52 GWh it had forecast for its first full year.",
			},
			{
				title: "Marine energy yearbook: Quillmere | Brackwater Institute",
				url: "https://brackwater-institute.example/yearbook/quillmere",
				date: "2026-03-30",
				snippet:
					"Our reading of the grid meter data puts the 2025 output of the Quillmere Tidal Array at 49.7 GWh. Two of its turbines stood still from June to August.",
			},
		],
		page: {
			url: "https://quillmere-tidal.example/about",
			title: "About the array | Quillmere Tidal",
			text: `# About the array

The Quillmere Tidal Array has 14 seabed turbines with a total capacity of 21 MW, in the strait between Port Quillmere and Osk Island.

## Price

The array sells its electricity at a fixed price of 164 pounds per MWh until 2039.

## Information for boaters

- Do not anchor within 400 metres of the yellow buoys.
- Vessels with a draught of more than 6.5 metres must use the eastern channel.
- During maintenance, on the first Monday of each month, the strait is closed from 09:00 to 13:00.`,
		},
	},
};

export const TOPIC_NAMES: readonly TopicName[] = ["ja", "en"];

export function citationInstructions(form: MarkerForm): string {
	if (form === "marker") return CITATION_INSTRUCTIONS;
	const end = "\n</citations>";
	return CITATION_INSTRUCTIONS.replace(
		end,
		`\n- A marker is one source ID between the brackets 【 and 】. Keep both brackets, and put nothing else between them.${end}`,
	);
}

function toolParts(
	toolCallId: string,
	toolName: string,
	input: ToolCallPart["input"],
	output: ToolResultPart["output"],
	bodyId: string,
): [ToolCallPart, ToolResultPart] {
	return [
		{ type: "tool-call", toolCallId, toolName, input },
		{
			type: "tool-result",
			toolCallId,
			toolName,
			isError: false,
			output,
			body: { blobHash: bodyId, mediaType: "text/markdown; charset=utf-8" },
		},
	];
}

// A question with the calls and results of `kagi_search` and `web_fetch`, in
// the form of the real tools' (but for the markers' own form). The answer comes
// next.
export function citationConversation(
	name: TopicName,
	form: MarkerForm,
): CitationConversation {
	const { question, query, results, page } = TOPICS[name];
	const markerLine = (id: string) =>
		`Citation Marker: ${writeMarker(form, id)}`;
	const searchIds = results.map((_, index) => `turn0search${index}`);
	const pageId = "turn1url0";
	const fetchedAt = "2026-06-10T03:00:00.000Z";

	const searchBody = results
		.map(({ title, url, date, snippet }, index) =>
			[
				`${index + 1}. **${title}**`,
				markerLine(searchIds[index] ?? ""),
				`URL: <${url}>`,
				`Date: ${date}`,
				snippet,
			].join("  \n   "),
		)
		.join("\n\n");
	const pageBody = `${markerLine(pageId)}\n\n${page.text}`;
	const bodies = new Map([
		["search", searchBody],
		["page", pageBody],
	]);

	return {
		system: citationInstructions(form),
		messages: [
			{ role: "user", content: [{ type: "text", text: question }] },
			{
				role: "assistant",
				content: [
					...toolParts(
						"call_search",
						"kagi_search",
						{ query },
						{
							query,
							offset: 0,
							results: results.length,
							nextOffset: null,
							cached: false,
							fetchedAt,
						},
						"search",
					),
					...toolParts(
						"call_fetch",
						"web_fetch",
						{ url: page.url },
						{
							url: page.url,
							finalUrl: page.url,
							status: 200,
							title: page.title,
							source: "direct",
							fetchedAt,
							totalChars: [...page.text].length,
							offset: 0,
							nextOffset: null,
							truncated: false,
							cached: false,
						},
						"page",
					),
				],
			},
		],
		loadBlob: (id) => {
			const body = bodies.get(id);
			if (body === undefined) throw new Error(`No body ${id}`);
			return new TextEncoder().encode(body);
		},
		sourceIds: [...searchIds, pageId],
	};
}
