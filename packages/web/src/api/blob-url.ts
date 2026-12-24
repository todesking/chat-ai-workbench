export function blobUrl(hash: string): string {
	return `/api/blobs/${encodeURIComponent(hash)}`;
}
