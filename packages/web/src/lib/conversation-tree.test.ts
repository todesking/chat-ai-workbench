import { describe, expect, it } from "vitest";
import {
	asideBranch,
	asideGroups,
	asideGroupsByReply,
	asideRootOf,
	childrenByParent,
	compareAskedAt,
	isInAside,
	leafAfterSwitch,
	outerAsideRootOf,
	siblingsOf,
	visiblePath,
} from "./conversation-tree.ts";

function node(
	id: string,
	parentId: string | null,
	createdAt: number,
	quote?: string,
) {
	return {
		id,
		parentId,
		createdAt,
		aside: quote === undefined ? null : { quote },
	};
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

describe("asides", () => {
	// u1 ─ a1 ─ u2 ─ a2 ─ z1 [s] ─ za1
	//       ├ x1 [q] ─ xa1 ─ xu2 ─ xa2
	//       │               └ n1 [inner] ─ na1
	//       ├ x2 [q] ─ xb1
	//       └ y1 [r] ─ ya1
	const tree = [
		node("u1", null, 1),
		node("a1", "u1", 2),
		node("u2", "a1", 3),
		node("a2", "u2", 4),
		node("x1", "a1", 5, "q"),
		node("xa1", "x1", 6),
		node("xu2", "xa1", 7),
		node("xa2", "xu2", 8),
		node("n1", "xa1", 9, "inner"),
		node("na1", "n1", 10),
		node("x2", "a1", 11, "q"),
		node("xb1", "x2", 12),
		node("y1", "a1", 13, "r"),
		node("ya1", "y1", 14),
		node("z1", "a2", 15, "s"),
		node("za1", "z1", 16),
	];
	const byId = new Map(tree.map((m) => [m.id, m]));
	const children = childrenByParent(tree);
	const get = (id: string) => {
		const message = byId.get(id);
		if (message === undefined) throw new Error(`no ${id}`);
		return message;
	};

	it("keeps aside roots out of the main thread's siblings", () => {
		expect(ids(siblingsOf(children, get("u2")))).toEqual(["u2"]);
		expect(ids(siblingsOf(children, get("a1")))).toEqual(["a1"]);
	});

	it("makes aside roots with the same quote siblings", () => {
		expect(ids(siblingsOf(children, get("x1")))).toEqual(["x1", "x2"]);
		expect(ids(siblingsOf(children, get("x2")))).toEqual(["x1", "x2"]);
		expect(ids(siblingsOf(children, get("y1")))).toEqual(["y1"]);
		expect(ids(siblingsOf(children, get("xu2")))).toEqual(["xu2"]);
		expect(ids(siblingsOf(children, get("n1")))).toEqual(["n1"]);
	});

	it("does not enter asides from the main thread", () => {
		expect(ids(visiblePath(tree, null))).toEqual(["u1", "a1", "u2", "a2"]);
		expect(ids(visiblePath(tree, "missing"))).toEqual(["u1", "a1", "u2", "a2"]);
		expect(ids(visiblePath(tree, "a2", "u1"))).toEqual([
			"u1",
			"a1",
			"u2",
			"a2",
		]);
		expect(ids(visiblePath(tree, "a2", "a1"))).toEqual([
			"u1",
			"a1",
			"u2",
			"a2",
		]);
		expect(leafAfterSwitch(tree, "a1")).toBe("a2");
		expect(leafAfterSwitch(tree, "u2")).toBe("a2");
	});

	it("searches inside the aside when starting there", () => {
		expect(ids(visiblePath(tree, "a2", "xa1"))).toEqual([
			"u1",
			"a1",
			"x1",
			"xa1",
			"xu2",
			"xa2",
		]);
		expect(leafAfterSwitch(tree, "x1")).toBe("xa2");
		expect(leafAfterSwitch(tree, "x2")).toBe("xb1");
		expect(leafAfterSwitch(tree, "n1")).toBe("na1");
	});

	it("finds the aside a message is in", () => {
		expect(asideRootOf(byId, "a2")).toBeUndefined();
		expect(asideRootOf(byId, "x1")?.id).toBe("x1");
		expect(asideRootOf(byId, "xa2")?.id).toBe("x1");
		expect(asideRootOf(byId, "na1")?.id).toBe("n1");
		expect(asideRootOf(byId, "missing")).toBeUndefined();
		expect(isInAside(byId, "u2")).toBe(false);
		expect(isInAside(byId, "xb1")).toBe(true);
	});

	it("finds the outer aside of a nested one", () => {
		expect(outerAsideRootOf(byId, "na1")?.id).toBe("x1");
		expect(outerAsideRootOf(byId, "n1")?.id).toBe("x1");
		expect(outerAsideRootOf(byId, "xa2")).toBeUndefined();
		expect(outerAsideRootOf(byId, "a2")).toBeUndefined();
	});

	it("gives the aside branch from its root down to the newest leaf", () => {
		const branch = asideBranch(tree, "x1");
		expect(branch?.root.id).toBe("x1");
		expect(ids(branch?.path ?? [])).toEqual(["x1", "xa1", "xu2", "xa2"]);
		expect(ids(asideBranch(tree, "xa1")?.path ?? [])).toEqual([
			"x1",
			"xa1",
			"xu2",
			"xa2",
		]);
		const nested = asideBranch(tree, "na1");
		expect(nested?.root.id).toBe("n1");
		expect(ids(nested?.path ?? [])).toEqual(["n1", "na1"]);
		expect(asideBranch(tree, "a1")).toBeUndefined();
		expect(asideBranch(tree, "missing")).toBeUndefined();
	});

	it("groups the asides of a reply by quote", () => {
		expect(asideGroups(tree, "a1")).toEqual([
			{
				quote: "q",
				count: 2,
				latestLeafId: "xb1",
				newestRoot: { id: "x2", createdAt: 11 },
			},
			{
				quote: "r",
				count: 1,
				latestLeafId: "ya1",
				newestRoot: { id: "y1", createdAt: 13 },
			},
		]);
		expect(asideGroups(tree, "xa1")).toEqual([
			{
				quote: "inner",
				count: 1,
				latestLeafId: "na1",
				newestRoot: { id: "n1", createdAt: 9 },
			},
		]);
		expect(asideGroups(tree, "a2")).toEqual([
			{
				quote: "s",
				count: 1,
				latestLeafId: "za1",
				newestRoot: { id: "z1", createdAt: 15 },
			},
		]);
		expect(asideGroups(tree, "u2")).toEqual([]);
		expect(asideGroups(tree, "missing")).toEqual([]);
	});

	it("groups the asides of all replies at once", () => {
		const byReply = asideGroupsByReply([...tree].reverse());
		expect([...byReply.keys()].sort()).toEqual(["a1", "a2", "xa1"]);
		expect(byReply.get("a1")).toEqual([
			{
				quote: "q",
				count: 2,
				latestLeafId: "xb1",
				newestRoot: { id: "x2", createdAt: 11 },
			},
			{
				quote: "r",
				count: 1,
				latestLeafId: "ya1",
				newestRoot: { id: "y1", createdAt: 13 },
			},
		]);
		expect(byReply.get("a2")).toMatchObject([{ quote: "s", count: 1 }]);
		expect(byReply.get("xa1")).toMatchObject([
			{ quote: "inner", latestLeafId: "na1" },
		]);
		expect(asideGroupsByReply(messages).size).toBe(0);
		expect(asideGroupsByReply([]).size).toBe(0);
	});

	it("takes the newest leaf of a group across its roots", () => {
		const later = [...tree, node("xc1", "xa2", 20)];
		expect(asideGroups(later, "a1")[0]).toMatchObject({
			quote: "q",
			count: 2,
			latestLeafId: "xc1",
			newestRoot: { id: "x2", createdAt: 11 },
		});
	});

	it("orders groups by when their quote was last asked about", () => {
		const asked = [...tree, node("x3", "a1", 20, "q")];
		const [q, r] = asideGroups(asked, "a1");
		if (q === undefined || r === undefined) throw new Error("no groups");
		expect(q.newestRoot).toEqual({ id: "x3", createdAt: 20 });
		expect(compareAskedAt(r, q)).toBeLessThan(0);
		expect(compareAskedAt(q, r)).toBeGreaterThan(0);
		const tied = [
			node("a", null, 1),
			node("k2", "a", 2, "k"),
			node("k1", "a", 2, "j"),
		];
		const groups = asideGroups(tied, "a");
		const k = groups.find((group) => group.quote === "k");
		const j = groups.find((group) => group.quote === "j");
		if (k === undefined || j === undefined) throw new Error("no groups");
		expect(compareAskedAt(j, k)).toBeLessThan(0);
		expect(compareAskedAt(k, k)).toBe(0);
	});
});
