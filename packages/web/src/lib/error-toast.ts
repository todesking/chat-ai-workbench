import { toast } from "sonner";

// Tells of a failure in a toast that stays until it is closed, also on other
// pages: what failed, and why on a line below.
export function errorToast(title: string, description?: string) {
	toast.error(title, {
		description,
		duration: Number.POSITIVE_INFINITY,
		closeButton: true,
	});
}
