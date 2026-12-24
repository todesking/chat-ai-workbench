import { describe, expect, it } from "vitest";
import { blobUrl } from "./blob-url.ts";

describe("blobUrl", () => {
	it("points at the blob endpoint", () => {
		expect(blobUrl("ab")).toBe("/api/blobs/ab");
	});
});
