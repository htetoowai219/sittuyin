// @vitest-environment jsdom

import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { PlayPageView, parsePlaySearch, resolveBotHumanSide } from "./play";

describe("parsePlaySearch & resolveBotHumanSide", () => {
	it("parses valid vs_bot search params and ignores invalid ones", () => {
		expect(
			parsePlaySearch({
				mode: "vs_bot",
				difficulty: "master",
				side: "black",
				tc: "rapid_10_5",
			}),
		).toEqual({
			mode: "vs_bot",
			difficulty: "master",
			side: "black",
			tc: "rapid_10_5",
		});

		expect(
			parsePlaySearch({
				mode: "invalid",
				difficulty: "grandmaster",
				side: "green",
				tc: "bullet_1_0",
			}),
		).toEqual({});
	});

	it("resolves red, black, and random sides deterministically", () => {
		expect(resolveBotHumanSide("red")).toBe("red");
		expect(resolveBotHumanSide("black")).toBe("black");
		expect(resolveBotHumanSide("random", () => 0.1)).toBe("red");
		expect(resolveBotHumanSide("random", () => 0.9)).toBe("black");
	});
});

describe("PlayPageView", () => {
	afterEach(() => {
		cleanup();
	});

	it("defaults to Pass and Play and switches to Play vs Bot with inline setup controls", () => {
		render(<PlayPageView locale="en" search={{}} />);

		expect(screen.getByTestId("mode-pass-and-play")).toBeTruthy();
		expect(screen.getByTestId("mode-vs-bot")).toBeTruthy();
		expect(screen.queryByTestId("bot-setup-controls")).toBeNull();

		fireEvent.click(screen.getByTestId("mode-vs-bot"));

		expect(screen.getByTestId("bot-setup-controls")).toBeTruthy();
		expect(screen.getByTestId("bot-difficulty-select")).toBeTruthy();
		expect(screen.getByTestId("bot-side-select")).toBeTruthy();
		expect(screen.getByText("Sittuyin Bot · Intermediate")).toBeTruthy();
	});

	it("renders localized Myanmar bot setup controls and HUD name under /my", () => {
		render(
			<PlayPageView
				locale="my"
				search={{ mode: "vs_bot", difficulty: "master", side: "red" }}
			/>,
		);

		expect(screen.getByTestId("bot-setup-controls")).toBeTruthy();
		expect(screen.getByText("စစ်တုရင်ဘော့ · ကျွမ်းကျင်")).toBeTruthy();
	});

	it("shows Rematch and Swap Sides after resignation and flips sides cleanly (AC-8)", async () => {
		render(
			<PlayPageView
				locale="en"
				search={{ mode: "vs_bot", difficulty: "beginner", side: "red" }}
			/>,
		);

		// Wait for bot (Black) to lock hidden setup, then apply random + lock for human (Red)
		const randomBtn = screen.getByTestId("setup-random-btn");
		fireEvent.click(randomBtn);

		const lockBtn = screen.getByTestId("setup-lock-btn");
		fireEvent.click(lockBtn);

		await waitFor(() => {
			expect(screen.getByTestId("resign-btn")).toBeTruthy();
		});

		fireEvent.click(screen.getByTestId("resign-btn"));

		await waitFor(() => {
			expect(screen.getByTestId("bot-rematch-btn")).toBeTruthy();
			expect(screen.getByTestId("bot-swap-sides-btn")).toBeTruthy();
		});

		// Click Swap Sides -> bot should now occupy Red HUD instead of Black HUD
		fireEvent.click(screen.getByTestId("bot-swap-sides-btn"));

		await waitFor(() => {
			expect(screen.getByTestId("player-hud-red").textContent).toContain(
				"Sittuyin Bot · Beginner",
			);
		});
	});
});
