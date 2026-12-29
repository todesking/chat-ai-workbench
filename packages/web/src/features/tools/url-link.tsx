import { TextLink } from "../../components/common/text-link.tsx";

// `url` must have passed `isHttpUrl`.
export function UrlLink({ url }: { url: string }) {
	return (
		<TextLink>
			<a href={url} target="_blank" rel="noreferrer">
				{url}
			</a>
		</TextLink>
	);
}
