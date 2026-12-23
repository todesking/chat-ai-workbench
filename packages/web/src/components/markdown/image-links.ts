import type { Element, ElementContent, Properties, Root, Text } from "hast";

function stringProperty(element: Element, name: string): string | undefined {
	const value = element.properties[name];
	return typeof value === "string" && value !== "" ? value : undefined;
}

// The `data-source-*` properties of `rehypeSourcePositions`, if there are any.
function sourceProperties(element: Element): Properties | undefined {
	const entries = Object.entries(element.properties).filter(([name]) =>
		name.startsWith("dataSource"),
	);
	return entries.length === 0 ? undefined : Object.fromEntries(entries);
}

function replaceImage(image: Element, inLink: boolean): ElementContent {
	const src = stringProperty(image, "src");
	const label = stringProperty(image, "alt") ?? src ?? "image";
	const text: Text = { type: "text", value: label };
	const position = sourceProperties(image);
	// Links cannot nest, so an image inside a link becomes its alt text.
	if (inLink || src === undefined) {
		return position === undefined
			? text
			: {
					type: "element",
					tagName: "span",
					properties: position,
					children: [text],
				};
	}
	return {
		type: "element",
		tagName: "a",
		properties: {
			// Draws an image icon before the text (see `index.css`).
			className: ["image-link"],
			href: src,
			title: `Image: ${src}`,
			...position,
		},
		children: [text],
	};
}

function replaceImages(parent: Root | Element, inLink: boolean): void {
	parent.children = parent.children.map((child) => {
		if (child.type !== "element") return child;
		if (child.tagName === "img") return replaceImage(child, inLink);
		replaceImages(child, inLink || child.tagName === "a");
		return child;
	});
}

// A rehype plugin that turns images into links labelled with their alt text,
// so that rendering does not request them: their URLs may carry what the model
// has read. It runs after `rehypeSourcePositions` and `rehypeSourceMarks`, and
// the links keep the images' source range.
export function rehypeImagesAsLinks() {
	return (tree: Root) => replaceImages(tree, false);
}
