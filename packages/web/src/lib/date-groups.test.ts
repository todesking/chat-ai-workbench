import { describe, expect, it } from "vitest";
import { groupByDate } from "./date-groups.ts";

describe("groupByDate", () => {
	const now = new Date(2026, 10, 24, 15, 0);
	const at = (day: number, hour = 12) =>
		new Date(2026, 10, day, hour).getTime();

	it("groups by local calendar day", () => {
		const items = [
			{ id: "a", updatedAt: at(24, 14) },
			{ id: "b", updatedAt: at(24, 0) },
			{ id: "c", updatedAt: at(23, 23) },
			{ id: "d", updatedAt: at(23, 0) },
			{ id: "e", updatedAt: at(22) },
			{ id: "f", updatedAt: at(17, 0) },
			{ id: "g", updatedAt: at(16, 23) },
			{ id: "h", updatedAt: at(1) },
		];
		expect(
			groupByDate(items, now).map((g) => [g.label, g.items.map((i) => i.id)]),
		).toEqual([
			["Today", ["a", "b"]],
			["Yesterday", ["c", "d"]],
			["Previous 7 days", ["e", "f"]],
			["Older", ["g", "h"]],
		]);
	});

	it("treats future timestamps as today and omits empty groups", () => {
		const items = [
			{ id: "a", updatedAt: at(25) },
			{ id: "b", updatedAt: at(1) },
		];
		expect(groupByDate(items, now).map((g) => g.label)).toEqual([
			"Today",
			"Older",
		]);
	});
});
