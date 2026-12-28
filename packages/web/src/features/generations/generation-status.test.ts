import { describe, expect, it } from "vitest";
import {
	GENERATION_PURPOSES,
	GENERATION_STATUSES,
} from "../../api/generation-list.ts";
import { GENERATION_STATUS, PURPOSE_LABELS } from "./generation-status.ts";

describe("GENERATION_STATUS", () => {
	it("gives each status its name and color", () => {
		expect(
			GENERATION_STATUSES.map((status) => [
				status,
				GENERATION_STATUS[status].label,
				GENERATION_STATUS[status].className,
			]),
		).toEqual([
			["running", "Running", "text-muted-foreground"],
			["complete", "Complete", "text-foreground"],
			["error", "Failed", "text-destructive"],
			["aborted", "Aborted", "text-warning"],
		]);
	});
});

describe("PURPOSE_LABELS", () => {
	it("names each purpose", () => {
		expect(GENERATION_PURPOSES.map((p) => PURPOSE_LABELS[p])).toEqual([
			"Reply",
			"Title",
		]);
	});
});
