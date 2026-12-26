import { afterEach, describe, expect, it } from "vitest";
import { placeMessage, readThreadPosition } from "./thread-position.ts";

const MESSAGE_HEIGHT = 300;

// A thread of messages laid out one below the other, MESSAGE_HEIGHT each,
// in a scroller 400 high at the top of the page (jsdom has no layout).
function thread(ids: string[]): HTMLElement {
	const scroller = document.createElement("section");
	const geometry = (element: HTMLElement, value: PropertyDescriptorMap) =>
		Object.defineProperties(element, value);
	geometry(scroller, {
		clientHeight: { value: 400 },
		scrollHeight: { value: ids.length * MESSAGE_HEIGHT },
		getBoundingClientRect: { value: () => new DOMRect(0, 0, 600, 400) },
	});
	ids.forEach((id, i) => {
		const article = document.createElement("article");
		article.dataset.messageId = id;
		geometry(article, {
			getBoundingClientRect: {
				value: () =>
					new DOMRect(
						0,
						i * MESSAGE_HEIGHT - scroller.scrollTop,
						600,
						MESSAGE_HEIGHT,
					),
			},
		});
		scroller.append(article);
	});
	document.body.append(scroller);
	return scroller;
}

afterEach(() => {
	document.body.replaceChildren();
});

describe("readThreadPosition", () => {
	it("gives the first message reaching below the top and its offset", () => {
		const scroller = thread(["a", "b", "c", "d"]);
		scroller.scrollTop = 350;
		expect(readThreadPosition(scroller)).toEqual({
			atEnd: false,
			messageId: "b",
			offset: -50,
		});
	});

	it("tells when the thread is at its end", () => {
		const scroller = thread(["a", "b", "c", "d"]);
		scroller.scrollTop = 798;
		expect(readThreadPosition(scroller)).toEqual({ atEnd: true });
	});
});

describe("placeMessage", () => {
	it("scrolls the message back to its offset", () => {
		const scroller = thread(["a", "b", "c", "d"]);
		expect(placeMessage(scroller, "c", 20)).toBe(true);
		expect(scroller.scrollTop).toBe(580);
	});

	it("scrolls the message's start to its scroll margin without an offset", () => {
		const scroller = thread(["a", "b", "c", "d"]);
		for (const article of scroller.querySelectorAll("article")) {
			article.style.scrollMarginTop = "76.5px";
		}
		expect(placeMessage(scroller, "c")).toBe(true);
		expect(scroller.scrollTop).toBe(523.5);
	});

	it("leaves the thread alone for a message it does not show", () => {
		const scroller = thread(["a", "b"]);
		scroller.scrollTop = 100;
		expect(placeMessage(scroller, "x", 0)).toBe(false);
		expect(scroller.scrollTop).toBe(100);
	});
});
