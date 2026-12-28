import {
	createMemoryHistory,
	createRootRoute,
	createRouter,
	Link,
	RouterProvider,
} from "@tanstack/react-router";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { TextLink } from "./text-link.tsx";

const LOOK = ["text-primary", "underline-offset-4", "hover:underline"];

describe("TextLink", () => {
	it("keeps the attributes and the class of an <a>", () => {
		render(
			<TextLink className="text-xs">
				<a
					href="https://example.com/"
					target="_blank"
					rel="noreferrer"
					className="wrap-anywhere"
				>
					Example
				</a>
			</TextLink>,
		);
		const link = screen.getByRole("link", { name: "Example" });
		expect(link).toHaveAttribute("href", "https://example.com/");
		expect(link).toHaveAttribute("target", "_blank");
		expect(link).toHaveAttribute("rel", "noreferrer");
		expect(link).toHaveClass(...LOOK, "text-xs", "wrap-anywhere");
		expect(link.parentElement?.children).toHaveLength(1);
	});

	it("keeps the attributes and the class of a <Link>", async () => {
		const router = createRouter({
			history: createMemoryHistory({ initialEntries: ["/"] }),
			routeTree: createRootRoute({
				component: () => (
					<TextLink className="font-medium">
						<Link
							to="/trash"
							title="Deleted conversations"
							className="wrap-anywhere"
						>
							Trash
						</Link>
					</TextLink>
				),
			}),
		});
		render(<RouterProvider router={router} />);
		const link = await screen.findByRole("link", { name: "Trash" });
		expect(link).toHaveAttribute("href", "/trash");
		expect(link).toHaveAttribute("title", "Deleted conversations");
		expect(link).toHaveClass(...LOOK, "font-medium", "wrap-anywhere");
	});
});
