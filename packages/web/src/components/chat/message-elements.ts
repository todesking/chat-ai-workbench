// The elements of the messages rendered in `root`, in the document's order.
export function messageArticles(root: ParentNode): HTMLElement[] {
	return [...root.querySelectorAll<HTMLElement>("article[data-message-id]")];
}

// Compares the ID instead of selecting by it, as it may come from the URL.
export function findMessageArticle(
	root: ParentNode,
	id: string,
): HTMLElement | undefined {
	return messageArticles(root).find(
		(article) => article.dataset.messageId === id,
	);
}
