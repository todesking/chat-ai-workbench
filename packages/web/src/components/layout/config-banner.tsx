import { useQuery, useQueryClient } from "@tanstack/react-query";
import { TriangleAlert } from "lucide-react";
import { useEffect, useRef } from "react";
import { configStatusQuery, queryKeys } from "../../lib/queries.ts";

function issuePath(path: readonly (string | number)[]): string {
	return path.length === 0 ? "(root)" : path.join(".");
}

// Shown while config.json cannot be loaded.
export function ConfigBanner() {
	const queryClient = useQueryClient();
	const status = useQuery(configStatusQuery);
	const error = status.data?.error ?? null;
	const hadError = useRef(false);

	// Once the file is fixed, the server serves its new contents.
	useEffect(() => {
		if (error !== null) {
			hadError.current = true;
		} else if (hadError.current) {
			hadError.current = false;
			for (const queryKey of [
				queryKeys.providers,
				queryKeys.presets,
				queryKeys.appSettings,
			]) {
				void queryClient.invalidateQueries({ queryKey });
			}
		}
	}, [error, queryClient]);

	if (status.data === undefined || error === null) return null;
	return (
		<div
			role="alert"
			className="flex shrink-0 gap-2 border-b border-warning bg-warning/10 px-4 py-2 text-sm"
		>
			<TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" />
			<div className="flex min-w-0 flex-col gap-1">
				<p className="font-medium">
					The configuration file could not be loaded. The last valid
					configuration stays in effect, and settings cannot be changed until
					the file is fixed.
				</p>
				<p className="text-xs break-all">
					<code className="font-mono">{status.data.configPath}</code>:{" "}
					{error.message}
				</p>
				{error.issues !== undefined && error.issues.length > 0 && (
					<ul className="list-disc pl-5 text-xs">
						{error.issues.map((issue) => (
							<li key={`${issuePath(issue.path)}:${issue.message}`}>
								<code className="font-mono">{issuePath(issue.path)}</code>:{" "}
								{issue.message}
							</li>
						))}
					</ul>
				)}
			</div>
		</div>
	);
}
