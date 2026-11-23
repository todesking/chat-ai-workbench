import { useEffect, useState } from "react";
import { client } from "./api.ts";

type HealthState =
	| { kind: "loading" }
	| { kind: "ok"; status: string }
	| { kind: "error"; message: string };

export function App() {
	const [health, setHealth] = useState<HealthState>({ kind: "loading" });

	useEffect(() => {
		let cancelled = false;
		(async () => {
			try {
				const res = await client.api.health.$get();
				if (!res.ok) {
					throw new Error(`HTTP ${res.status}`);
				}
				const body = await res.json();
				if (!cancelled) setHealth({ kind: "ok", status: body.status });
			} catch (e) {
				if (!cancelled) {
					setHealth({
						kind: "error",
						message: e instanceof Error ? e.message : String(e),
					});
				}
			}
		})();
		return () => {
			cancelled = true;
		};
	}, []);

	return (
		<main>
			<h1>Chat AI Workbench</h1>
			<p>
				Server health:{" "}
				{health.kind === "loading"
					? "checking..."
					: health.kind === "ok"
						? health.status
						: `error (${health.message})`}
			</p>
		</main>
	);
}
