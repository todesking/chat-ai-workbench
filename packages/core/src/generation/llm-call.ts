import { CITATION_STOP, type ModelContext } from "@caw/shared";
import type { LlmRequest } from "../llm/types.ts";
import { newlyCitedSources, type SourcesById } from "./cited-sources.ts";
import type { GenerationOutput } from "./output.ts";
import type { ExecutionEnvironment, Outcome } from "./types.ts";

// Streams one LLM call into the output. Returns the outcome when the
// generation ends here (abort or error), undefined when the call finished.
// `inputSources` are what the text may cite besides the output's own sources.
export async function runLlmCall(
	{ streamLlm, now }: ExecutionEnvironment,
	output: GenerationOutput,
	context: ModelContext,
	request: LlmRequest,
	inputSources: SourcesById,
): Promise<Outcome | undefined> {
	const call = output.startLlmCall({ startedAt: now(), context });
	const stream = streamLlm(request);
	output.setLlmStream(call, stream);
	let finished = false;
	// The positions in the output by the adapter's part indices, which start
	// at 0 in each call.
	const positions = new Map<number, number>();
	// The recorded IDs of the calls the provider ran, by the received ones.
	const hostedCallIds = new Map<string, string>();
	for await (const event of stream) {
		switch (event.type) {
			case "part-start":
				positions.set(event.index, output.startPart(event.partType));
				break;
			case "delta": {
				const position = positions.get(event.index);
				if (position === undefined) break;
				const part = output.parts[position];
				if (part?.type === "text" && event.text.includes(CITATION_STOP)) {
					// Before the text, so that no marker is shown without its source.
					const text = part.text + event.text;
					for (const source of newlyCitedSources(
						text,
						output.parts,
						inputSources,
					)) {
						output.addPart(source);
					}
				}
				output.appendText(position, event.text);
				break;
			}
			case "part-end": {
				const position = positions.get(event.index);
				if (position !== undefined) {
					output.endPart(position, event.providerMetadata);
				}
				break;
			}
			case "tool-call": {
				const { toolName, input, providerMetadata, providerExecuted } = event;
				const toolCallId = output.uniqueToolCallId(event.toolCallId);
				if (providerExecuted) hostedCallIds.set(event.toolCallId, toolCallId);
				const position = output.addPart({
					type: "tool-call",
					toolCallId,
					toolName,
					input,
					...(providerMetadata === undefined ? {} : { providerMetadata }),
					...(providerExecuted ? { providerExecuted } : {}),
				});
				positions.set(event.index, position);
				break;
			}
			case "tool-result": {
				const { toolName, isError, output: result } = event;
				const toolCallId = hostedCallIds.get(event.toolCallId);
				if (toolCallId === undefined) break;
				output.addPart({
					type: "tool-result",
					toolCallId,
					toolName,
					isError,
					output: result,
					providerExecuted: true,
				});
				break;
			}
			case "compaction":
				output.addPart({
					type: "compaction",
					providerMetadata: event.providerMetadata,
				});
				break;
			case "usage":
				output.setUsage(call, event.usage, event.providerUsage);
				break;
			case "retrying":
				output.retrying(event);
				break;
			case "finish":
				output.setFinishReason(call, event.finishReason);
				finished = true;
				break;
			case "error": {
				if (event.code === "aborted") return { status: "aborted" };
				const { code, message, status, details } = event;
				return {
					status: "error",
					error: {
						code,
						message,
						...(status === undefined ? {} : { status }),
						...(details === undefined ? {} : { details }),
					},
				};
			}
		}
	}
	if (finished) {
		output.endLlmCall(call, now());
		return undefined;
	}
	if (request.signal?.aborted) return { status: "aborted" };
	return {
		status: "error",
		error: {
			code: "stream_error",
			message: "The response ended without finishing",
		},
	};
}
