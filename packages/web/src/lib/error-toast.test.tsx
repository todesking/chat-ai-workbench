import { act, fireEvent, render, screen } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Toaster } from "../components/ui/sonner.tsx";
import { shownToasts } from "../test-utils.tsx";
import { errorToast } from "./error-toast.ts";

const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

describe("errorToast", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it("stays until it is closed, unlike a toast of a success", async () => {
		render(<Toaster />);
		errorToast('Could not delete "Atlas"', "The disk is full");
		toast.success("Saved");
		await pass(100);
		expect(shownToasts()).toEqual([
			["Saved", undefined],
			['Could not delete "Atlas"', "The disk is full"],
		]);

		await pass(10 * 60_000);
		expect(shownToasts()).toEqual([
			['Could not delete "Atlas"', "The disk is full"],
		]);

		fireEvent.click(screen.getByRole("button", { name: "Close" }));
		await pass(1000);
		expect(shownToasts()).toEqual([]);
	});

	it("can leave out the second line", async () => {
		render(<Toaster />);
		errorToast("Could not copy the code");
		await pass(100);
		expect(shownToasts()).toEqual([["Could not copy the code", undefined]]);
	});

	// Relies on the cleanup of the setup file, after the test above.
	it("is not left for the next test", async () => {
		render(<Toaster />);
		await pass(100);
		expect(shownToasts()).toEqual([]);
	});
});
