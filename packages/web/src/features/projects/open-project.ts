import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMatchRoute, useRouter } from "@tanstack/react-router";
import { conversationQuery } from "../../api/queries.ts";

// Gives the ids in the latest location, also while its page is still loading.
// The function returned reads them as of its call, also after the component is
// gone.
function useOpenIds() {
	const router = useRouter();
	const matchRoute = useMatchRoute();
	return () => {
		// Without `pending`, a location being loaded is not matched yet.
		const pending = router.state.status === "pending" || undefined;
		const project = matchRoute({ to: "/p/$projectId", fuzzy: true, pending });
		const conversation = matchRoute({ to: "/c/$conversationId", pending });
		return {
			projectId: project === false ? null : project.projectId,
			conversationId:
				conversation === false ? null : conversation.conversationId,
		};
	};
}

// The project shown: the open page's, or the open conversation's.
export function useOpenProjectId(): string | null {
	const { projectId, conversationId } = useOpenIds()();
	// Read from the cache only: the conversation page fetches it.
	const conversationProject = useQuery({
		...conversationQuery(conversationId ?? ""),
		enabled: false,
		select: (conversation) => conversation.projectId,
	});
	return projectId ?? conversationProject.data ?? null;
}

// Returns a function that tells the same as of its call, also after the
// component is gone.
export function useGetOpenProjectId(): () => string | null {
	const queryClient = useQueryClient();
	const openIds = useOpenIds();
	return () => {
		const { projectId, conversationId } = openIds();
		if (projectId !== null || conversationId === null) return projectId;
		return (
			queryClient.getQueryData(conversationQuery(conversationId).queryKey)
				?.projectId ?? null
		);
	};
}
