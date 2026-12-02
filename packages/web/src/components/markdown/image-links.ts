import type { Element, ElementContent, Root, Text } from "hast";

function stringProperty(element: Element, name: string): string | undefined {
	const value = element.properties[name];
	return typeof value === "string" && value !== "" ? value : undefined;
}

function replaceImages(
	children: ElementContent[],
	inLink: boolean,
): ElementContent[] {
	return children.map((child) => {
		if (child.type !== "element") return child;
		if (child.tagName === "img") {
			const src = stringProperty(child, "src");
			const label = stringProperty(child, "alt") ?? src ?? "image";
			const text: Text = { type: "text", value: label };
			// Links cannot nest, so an image inside a link becomes its alt text.
			if (inLink || src === undefined) return text;
			return {
				type: "element",
				tagName: "a",
				properties: { href: src, title: `Image: ${src}` },
				children: [text],
			};
		}
		child.children = replaceImages(
			child.children,
			inLink || child.tagName === "a",
		);
		return child;
	});
}

// Turns images into links labelled with their alt text, so that rendering
// does not request them.
export function rehypeImagesAsLinks() {
	return (tree: Root) => {
		tree.children = tree.children.map((child) =>
			child.type === "doctype"
				? child
				: (replaceImages([child], false)[0] ?? child),
		);
	};
}
