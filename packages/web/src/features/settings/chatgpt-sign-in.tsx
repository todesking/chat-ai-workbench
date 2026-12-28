import { useQuery, useQueryClient } from "@tanstack/react-query";
import { LoaderCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { apiCall, client, errorMessage } from "../../api/client.ts";
import { chatgptStatusQuery, queryKeys } from "../../api/queries.ts";
import { refreshConfigStatusOn } from "../../api/query-client.ts";
import type { ChatGptStatus } from "../../api/types.ts";
import { ConfirmDialog } from "../../components/common/confirm-dialog.tsx";
import { TextLink } from "../../components/common/text-link.tsx";
import { Button } from "../../components/ui/button.tsx";
import { describeChatGptStatus } from "./chatgpt.ts";

type SignIn =
	| { kind: "idle"; notice: string | null }
	| { kind: "starting" }
	| {
			kind: "waiting";
			authorizeUrl: string;
			// Unix ms when the server forgets the pending sign-in.
			expiresAt: number;
			// The browser refused to open the tab.
			blocked: boolean;
	  };

const IDLE: SignIn = { kind: "idle", notice: null };

const STATUS_CLASS: Record<ChatGptStatus["status"], string> = {
	"signed-out": "text-muted-foreground",
	"signed-in": "text-success",
	"needs-sign-in": "text-warning",
};

// The ChatGPT sign-in of a saved chatgpt provider. The sign-in completes in
// another tab (ChatGPT redirects to the API server), which the application's
// events tell about; until then, or until the pending sign-in expires, this
// shows that it is waiting.
export function ChatGptSignIn({
	id,
	label,
	onSignedIn,
	onSignedOut,
}: {
	id: string;
	// How the provider is named to the user.
	label: string;
	onSignedIn: () => void;
	onSignedOut: () => void;
}) {
	const queryClient = useQueryClient();
	const [signIn, setSignIn] = useState<SignIn>(IDLE);
	const [confirmingSignOut, setConfirmingSignOut] = useState(false);
	const waiting = signIn.kind === "waiting";
	const status = useQuery(chatgptStatusQuery(id));
	const current = status.data?.status;

	useEffect(() => {
		if (waiting && current === "signed-in") {
			setSignIn(IDLE);
			onSignedIn();
		}
	}, [waiting, current, onSignedIn]);

	useEffect(() => {
		if (signIn.kind !== "waiting") return;
		const timer = setTimeout(
			() =>
				setSignIn({
					kind: "idle",
					notice: "The sign-in was not completed in time. Try again.",
				}),
			Math.max(signIn.expiresAt - Date.now(), 0),
		);
		return () => clearTimeout(timer);
	}, [signIn]);

	const start = async () => {
		setSignIn({ kind: "starting" });
		try {
			const login = await apiCall(
				client.api.providers[":id"].chatgpt.login.$post({ param: { id } }),
			);
			const tab = window.open(login.authorizeUrl, "_blank");
			// The authorization page has no business with this one.
			if (tab !== null) tab.opener = null;
			setSignIn({
				kind: "waiting",
				authorizeUrl: login.authorizeUrl,
				expiresAt: login.expiresAt,
				blocked: tab === null,
			});
		} catch (error) {
			refreshConfigStatusOn(queryClient, error);
			setSignIn({ kind: "idle", notice: errorMessage(error) });
		}
	};

	const signOut = async () => {
		const next = await apiCall(
			client.api.providers[":id"].chatgpt.logout.$post({ param: { id } }),
		);
		queryClient.setQueryData(queryKeys.chatgptStatus(id), next);
		onSignedOut();
	};

	let state = (
		<span className="text-muted-foreground">Checking the sign-in...</span>
	);
	if (status.isError) {
		state = (
			<span className="text-destructive">
				Could not get the sign-in state: {status.error.message}
			</span>
		);
	} else if (status.data !== undefined) {
		state = (
			<span className={STATUS_CLASS[status.data.status]}>
				{describeChatGptStatus(status.data)}
			</span>
		);
	}

	let action = null;
	if (signIn.kind === "waiting") {
		action = (
			<Button
				type="button"
				variant="outline"
				size="xs"
				onClick={() => setSignIn(IDLE)}
			>
				Cancel
			</Button>
		);
	} else if (current === "signed-in") {
		action = (
			<Button
				type="button"
				variant="outline"
				size="xs"
				onClick={() => setConfirmingSignOut(true)}
			>
				Sign out
			</Button>
		);
	} else if (current !== undefined) {
		action = (
			<Button
				type="button"
				size="xs"
				disabled={signIn.kind === "starting"}
				onClick={() => void start()}
			>
				Continue with ChatGPT
			</Button>
		);
	}

	return (
		<div className="flex flex-col gap-1 text-xs">
			<div className="flex items-start justify-between gap-2">
				<span
					role="status"
					aria-label={`ChatGPT sign-in of ${label}`}
					className="min-w-0 wrap-anywhere"
				>
					{state}
				</span>
				{action}
			</div>
			{signIn.kind === "waiting" && (
				<p className="flex items-center gap-1.5 text-muted-foreground">
					<LoaderCircle className="size-3 shrink-0 animate-spin" />
					{signIn.blocked ? (
						<span>
							The browser blocked the new tab.{" "}
							<TextLink>
								<a
									href={signIn.authorizeUrl}
									target="_blank"
									rel="noopener noreferrer"
								>
									Open the ChatGPT sign-in page
								</a>
							</TextLink>
						</span>
					) : (
						<span>Waiting for the sign-in in the new tab...</span>
					)}
				</p>
			)}
			{signIn.kind === "idle" && signIn.notice !== null && (
				<p role="alert" className="text-destructive">
					{signIn.notice}
				</p>
			)}
			{confirmingSignOut && (
				<ConfirmDialog
					title={`Sign out of ChatGPT for ${label}?`}
					description="Generating with this provider fails until you sign in again."
					confirmLabel="Sign out"
					failureTitle={`Could not sign out of ChatGPT for "${label}"`}
					onConfirm={signOut}
					onOpenChange={(open) => {
						if (!open) setConfirmingSignOut(false);
					}}
				/>
			)}
		</div>
	);
}
