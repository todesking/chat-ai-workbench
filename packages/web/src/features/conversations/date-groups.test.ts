import { describe, expect, it } from "vitest";
import { groupByDate } from "./date-groups.ts";

describe("groupByDate", () => {
	const now = new Date(2026, 10, 24, 15, 0);
	const at = (month: number, day: number, hour = 12, year = 2026) =>
		new Date(year, month, day, hour).getTime();
	const short = (year: number, month: number, day: number, withYear: boolean) =>
		new Date(year, month, day).toLocaleDateString(undefined, {
			year: withYear ? "numeric" : undefined,
			month: "short",
			day: "numeric",
		});

	it("groups by local calendar day with a label per day", () => {
		const items = [
			{ id: "a", updatedAt: at(10, 24, 14) },
			{ id: "b", updatedAt: at(10, 24, 0) },
			{ id: "c", updatedAt: at(10, 23, 23) },
			{ id: "d", updatedAt: at(10, 23, 0) },
			{ id: "e", updatedAt: at(10, 2) },
			{ id: "f", updatedAt: at(10, 2, 1) },
			{ id: "g", updatedAt: at(11, 30, 12, 2025) },
		];
		expect(
			groupByDate(items, now).map((g) => [g.label, g.items.map((i) => i.id)]),
		).toEqual([
			["Today", ["a", "b"]],
			["Yesterday", ["c", "d"]],
			[short(2026, 10, 2, false), ["e", "f"]],
			[short(2025, 11, 30, true), ["g"]],
		]);
	});

	it("shows the month and day without a year for this year", () => {
		const [group] = groupByDate([{ updatedAt: at(10, 2) }], now);
		expect(group?.label).toBe(short(2026, 10, 2, false));
		expect(group?.label).not.toContain("2026");
	});

	it("treats future timestamps as today", () => {
		const items = [{ id: "a", updatedAt: at(10, 25) }];
		expect(groupByDate(items, now).map((g) => g.label)).toEqual(["Today"]);
	});
});
