import { describe, expect, it } from "vitest";
import {
	childrenByParent,
	leafAfterSwitch,
	visiblePath,
} from "./conversation-tree.ts";

function node(id: string, parentId: string | null, createdAt: number) {
	return { id, parentId, createdAt };
}

// u1 ─ a1 ─ u2 ─ a2
//    │         └ a2b (newest leaf under u2)
//    └ a1b ─ u3 ─ a3
const messages = [
	node("u1", null, 1),
	node("a1", "u1", 2),
	node("u2", "a1", 3),
	node("a2", "u2", 4),
	node("a1b", "u1", 5),
	node("u3", "a1b", 6),
	node("a3", "u3", 7),
	node("a2b", "u2", 8),
];

const ids = (path: { id: string }[]) => path.map((m) => m.id);

describe("visiblePath", () => {
	it("follows the active leaf up to the root", () => {
		expect(ids(visiblePath(messages, "a2"))).toEqual(["u1", "a1", "u2", "a2"]);
		expect(ids(visiblePath(messages, "a3"))).toEqual(["u1", "a1b", "u3", "a3"]);
	});

	it("stops at an active leaf that is not a leaf", () => {
		expect(ids(visiblePath(messages, "u2"))).toEqual(["u1", "a1", "u2"]);
	});

	it("shows the branch through ?m= down to its newest leaf", () => {
		expect(ids(visiblePath(messages, "a3", "u2"))).toEqual([
			"u1",
			"a1",
			"u2",
			"a2b",
		]);
		expect(ids(visiblePath(messages, "a2", "a1b"))).toEqual([
			"u1",
			"a1b",
			"u3",
			"a3",
		]);
	});

	it("shows a leaf given as ?m= itself", () => {
		expect(ids(visiblePath(messages, "a3", "a2"))).toEqual([
			"u1",
			"a1",
			"u2",
			"a2",
		]);
	});

	it("picks the newest leaf of the whole tree for ?m= at the root", () => {
		expect(ids(visiblePath(messages, "a2", "u1"))).toEqual([
			"u1",
			"a1",
			"u2",
			"a2b",
		]);
	});

	it("breaks created_at ties by id", () => {
		const tied = [node("r", null, 1), node("x1", "r", 2), node("x2", "r", 2)];
		expect(ids(visiblePath(tied, null, "r"))).toEqual(["r", "x2"]);
	});

	it("ignores an unknown ?m= and uses the active leaf", () => {
		expect(ids(visiblePath(messages, "a2", "missing"))).toEqual([
			"u1",
			"a1",
			"u2",
			"a2",
		]);
	});

	it("falls back to the newest leaf without a known active leaf", () => {
		expect(ids(visiblePath(messages, null))).toEqual(["u1", "a1", "u2", "a2b"]);
		expect(ids(visiblePath(messages, "missing"))).toEqual([
			"u1",
			"a1",
			"u2",
			"a2b",
		]);
	});

	it("returns an empty path for an empty conversation", () => {
		expect(visiblePath([], null)).toEqual([]);
		expect(visiblePath([], null, "x")).toEqual([]);
	});

	it("handles multiple roots", () => {
		const roots = [
			node("r1", null, 1),
			node("r2", null, 2),
			node("c", "r1", 3),
		];
		expect(ids(visiblePath(roots, "r2"))).toEqual(["r2"]);
		expect(ids(visiblePath(roots, null))).toEqual(["r1", "c"]);
	});
});

describe("childrenByParent", () => {
	it("lists siblings oldest first", () => {
		const children = childrenByParent([...messages].reverse());
		expect(ids(children.get("u1") ?? [])).toEqual(["a1", "a1b"]);
		expect(ids(children.get("u2") ?? [])).toEqual(["a2", "a2b"]);
		expect(ids(children.get(null) ?? [])).toEqual(["u1"]);
		expect(children.get("a3")).toBeUndefined();
	});

	it("breaks created_at ties by id", () => {
		const tied = [node("r", null, 1), node("x2", "r", 2), node("x1", "r", 2)];
		expect(ids(childrenByParent(tied).get("r") ?? [])).toEqual(["x1", "x2"]);
	});
});

describe("leafAfterSwitch", () => {
	it("picks the newest leaf under the sibling", () => {
		expect(leafAfterSwitch(messages, "a1")).toBe("a2b");
		expect(leafAfterSwitch(messages, "a1b")).toBe("a3");
	});

	it("compares leaves by created_at, not by depth or position", () => {
		const tree = [
			node("r", null, 1),
			node("s", "r", 2),
			node("deep1", "s", 3),
			node("deep2", "deep1", 4),
			node("shallow", "s", 9),
		];
		expect(leafAfterSwitch(tree, "s")).toBe("shallow");
	});

	it("returns a sibling without children itself", () => {
		expect(leafAfterSwitch(messages, "a2")).toBe("a2");
	});

	it("breaks created_at ties by id", () => {
		const tied = [node("r", null, 1), node("x2", "r", 2), node("x1", "r", 2)];
		expect(leafAfterSwitch(tied, "r")).toBe("x2");
	});

	it("returns undefined for an unknown message", () => {
		expect(leafAfterSwitch(messages, "missing")).toBeUndefined();
	});
});
