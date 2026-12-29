import { useQuery } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import { ExternalLink } from "lucide-react";
import {
	type MouseEvent,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { generationListQuery, providersQuery } from "../../api/queries.ts";
import { Button } from "../../components/ui/button.tsx";
import {
	SheetDescription,
	SheetHeader,
	SheetTitle,
} from "../../components/ui/sheet.tsx";
import { providerLabel } from "../../lib/provider-names.ts";
import { usePagedQuery } from "../../lib/use-paged-query.ts";
import { GenerationList } from "../generations/generation-list.tsx";
import {
	GenerationSheet,
	GenerationSheetDetails,
} from "./generation-details-sheet.tsx";

// The generations of a conversation. The details of one take the place of the
// list, which stays mounted to keep its pages. Render it only while it should be
// shown.
export function GenerationsSheet({
	conversationId,
	onClose,
}: {
	conversationId: string;
	onClose: () => void;
}) {
	const router = useRouter();
	const search = { conversationId };
	const list = usePagedQuery(generationListQuery(search));
	const providers = useQuery(providersQuery);
	const [openedId, setOpenedId] = useState<string | null>(null);
	const listElement = useRef<HTMLDivElement>(null);
	// Where the list was left for the details.
	const left = useRef<{ id: string; scrollTop: number } | null>(null);

	useLayoutEffect(() => {
		const element = listElement.current;
		if (openedId !== null || left.current === null || element === null) return;
		const { id, scrollTop } = left.current;
		element.scrollTop = scrollTop;
		element
			.querySelector<HTMLElement>(`[data-generation-id="${id}"] a`)
			?.focus({ preventScroll: true });
	}, [openedId]);

	// The details link to messages of this same page, which stays mounted. The
	// URL is only replaced by the page itself, as when a reply has started.
	useEffect(
		() =>
			router.history.subscribe(({ action }) => {
				if (action.type !== "REPLACE") onClose();
			}),
		[router, onClose],
	);
	// A link to the message already in the URL changes no history.
	const closeOnCurrentLink = ({ target }: MouseEvent) => {
		if (!(target instanceof Element)) return;
		const href = target.closest("a")?.getAttribute("href");
		if (href === router.state.location.href) onClose();
	};

	return (
		<GenerationSheet onClose={onClose} onClick={closeOnCurrentLink}>
			{openedId === null ? (
				<SheetHeader className="pb-0">
					<SheetTitle>Generations</SheetTitle>
					<SheetDescription>
						Model calls in this conversation, newest first.
					</SheetDescription>
					<Button asChild variant="outline" size="xs" className="self-start">
						<Link to="/generations" search={search}>
							<ExternalLink />
							Open in page
						</Link>
					</Button>
				</SheetHeader>
			) : (
				<GenerationSheetDetails
					generationId={openedId}
					onBack={() => setOpenedId(null)}
				/>
			)}
			<div
				ref={listElement}
				hidden={openedId !== null}
				className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 pb-4"
			>
				<GenerationList
					list={list}
					providerName={(id) => providerLabel(id, providers.data)}
					onOpen={(id) => {
						left.current = {
							id,
							scrollTop: listElement.current?.scrollTop ?? 0,
						};
						setOpenedId(id);
					}}
				/>
			</div>
		</GenerationSheet>
	);
}
