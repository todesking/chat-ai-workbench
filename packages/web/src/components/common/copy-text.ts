import { toast } from "sonner";
import { writeClipboardText } from "../../lib/clipboard.ts";

export async function copyText(text: string, failureMessage: string) {
	try {
		await writeClipboardText(text);
		toast.success("Copied to the clipboard");
	} catch (error) {
		toast.error(failureMessage, {
			description: error instanceof Error ? error.message : undefined,
		});
	}
}
