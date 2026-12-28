import { toast } from "sonner";
import { writeClipboardText } from "../../lib/clipboard.ts";
import { errorToast } from "../../lib/error-toast.ts";

export async function copyText(text: string, failureMessage: string) {
	try {
		await writeClipboardText(text);
		toast.success("Copied to the clipboard");
	} catch (error) {
		errorToast(
			failureMessage,
			error instanceof Error ? error.message : undefined,
		);
	}
}
