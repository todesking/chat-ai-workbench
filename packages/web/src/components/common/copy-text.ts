import { toast } from "sonner";

export async function copyText(text: string, failureMessage: string) {
	try {
		await navigator.clipboard.writeText(text);
		toast.success("Copied to the clipboard");
	} catch (error) {
		toast.error(failureMessage, {
			description: error instanceof Error ? error.message : undefined,
		});
	}
}
