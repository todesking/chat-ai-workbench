import { Link, type LinkProps, Outlet } from "@tanstack/react-router";
import { KeyRound, Layers, Settings, Wrench } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "../components/ui/button.tsx";

function SettingsLink({
	to,
	children,
}: {
	to: LinkProps["to"];
	children: ReactNode;
}) {
	return (
		<Button asChild variant="ghost" size="sm">
			<Link
				to={to}
				activeProps={{ className: "bg-muted text-foreground" }}
				inactiveProps={{ className: "text-muted-foreground" }}
			>
				{children}
			</Link>
		</Button>
	);
}

// Kept out of the settings pages' lazy chunks, so it must stay light.
export function SettingsLayout() {
	return (
		<div className="flex flex-col">
			<nav
				aria-label="Settings"
				className="flex flex-wrap items-center gap-1 border-b border-border px-6 py-2"
			>
				<SettingsLink to="/settings/providers">
					<KeyRound />
					Providers
				</SettingsLink>
				<SettingsLink to="/settings/presets">
					<Layers />
					Presets
				</SettingsLink>
				<SettingsLink to="/settings/tools">
					<Wrench />
					Tools
				</SettingsLink>
				<SettingsLink to="/settings/general">
					<Settings />
					General
				</SettingsLink>
			</nav>
			<Outlet />
		</div>
	);
}
