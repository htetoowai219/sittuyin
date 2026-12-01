// @vitest-environment jsdom

import type { BotDifficulty } from "@sittuyin/ai";
import { getLegalMoves, type Side } from "@sittuyin/engine";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DirectBotEngineClient } from "../bot/bot-engine-client";
import type {
	BotEngineClient,
	SearchMoveRequest,
	SelectSetupRequest,
} from "../bot/bot-protocol";
import {
	computeBotPacingDelayMs,
	computeBotTimeBudgetMs,
	useBotMatchAdapter,
} from "./bot-match-adapter";
import type { MatchClockState } from "./types";

describe("bot-match-adapter helpers", () => {
	it("scales bot search budget down when clock is low", () => {
		const clock: MatchClockState = {
			enabled: true,
			timeControl: "classical_30_0",
			remainingMs: { red: 600_000, black: 5_000 },
			activeSide: "black",
			lowTimeThresholdMs: 30_000,
			criticalTimeThresholdMs: 10_000,
			syncedAtMs: Date.now(),
		};
		const masterLow = computeBotTimeBudgetMs("master", clock, "black");
		expect(masterLow).toBe(300);
		expect(masterLow).toBeLessThan(2000);
		expect(masterLow).toBeGreaterThanOrEqual(80);

		const untimed = computeBotTimeBudgetMs("master", null, "black");
		expect(untimed).toBe(2000);
	});

	it("enforces 350ms pacing floor unless under 15s clock pressure", () => {
		expect(computeBotPacingDelayMs(100, null, "black")).toBe(250);
		expect(computeBotPacingDelayMs(400, null, "black")).toBe(0);

		const lowClock: MatchClockState = {
			enabled: true,
			timeControl: "rapid_10_5",
			remainingMs: { red: 600_000, black: 10_000 },
			activeSide: "black",
			lowTimeThresholdMs: 30_000,
			criticalTimeThresholdMs: 10_000,
			syncedAtMs: Date.now(),
		};
		expect(computeBotPacingDelayMs(50, lowClock, "black")).toBe(0);
	});
});

describe("useBotMatchAdapter", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("locks hidden bot setup immediately, hides it from human view, and lets bot open when human is Black", async () => {
		const { result, unmount } = renderHook(() =>
			useBotMatchAdapter({
				difficulty: "beginner",
				humanSide: "black",
				timeControl: null,
				locale: "en",
				seed: 7,
				minPacingMs: 0,
				clientFactory: () => new DirectBotEngineClient(),
			}),
		);

		await waitFor(() => {
			expect(result.current.adapter.view.setupReady.red).toBe(true);
		});

		expect(result.current.adapter.view.phase).toBe("setup");
		expect(result.current.adapter.view.viewer).toBe("black");
		const visibleRedOfficers = result.current.adapter.view.board.filter(
			(piece) =>
				piece !== null && piece.side === "red" && piece.role !== "pawn",
		);
		expect(visibleRedOfficers).toHaveLength(0);

		expect(result.current.adapter.players.red.displayName).toBe(
			"Sittuyin Bot · Beginner",
		);
		expect(result.current.adapter.players.red.rating).toBeNull();

		await act(async () => {
			const rand = await result.current.adapter.applyRandomSetup();
			expect(rand.ok).toBe(true);
		});
		await act(async () => {
			const confirmed = await result.current.adapter.dispatchSetup({
				kind: "lock",
			});
			expect(confirmed.ok).toBe(true);
		});

		await waitFor(() => {
			expect(result.current.adapter.view.phase).toBe("playing");
			expect(result.current.adapter.view.moveHistory.length).toBe(1);
			expect(result.current.adapter.view.turn).toBe("black");
		});
		expect(result.current.adapter.isInteractive).toBe(true);
		expect(result.current.adapter.isOpponentThinking).toBe(false);

		unmount();
	});

	it("discards stale bot search responses when match is reset or difficulty changes mid-search (AC-7)", async () => {
		let resolveDelayedSearch:
			| ((val: Awaited<ReturnType<BotEngineClient["searchMove"]>>) => void)
			| null = null;
		const direct = new DirectBotEngineClient();
		const cancelSpy = vi.fn();

		const mockClient: BotEngineClient = {
			selectSetup: (req: SelectSetupRequest) => direct.selectSetup(req),
			searchMove: (req: SearchMoveRequest) =>
				new Promise((resolve) => {
					resolveDelayedSearch = resolve;
					void req;
				}),
			cancelPending: cancelSpy,
			dispose: () => direct.dispose(),
		};

		const { result, rerender, unmount } = renderHook(
			({
				difficulty,
				humanSide,
			}: {
				difficulty: BotDifficulty;
				humanSide: Side;
			}) =>
				useBotMatchAdapter({
					difficulty,
					humanSide,
					timeControl: null,
					locale: "en",
					seed: 5,
					minPacingMs: 0,
					clientFactory: () => mockClient,
				}),
			{
				initialProps: {
					difficulty: "intermediate" as BotDifficulty,
					humanSide: "red" as Side,
				},
			},
		);

		await waitFor(() => {
			expect(result.current.adapter.view.setupReady.black).toBe(true);
		});

		act(() => {
			result.current.adapter.dispatchSetup({
				kind: "apply_preset",
				presetId: "sin_cha",
			});
			result.current.adapter.dispatchSetup({ kind: "lock" });
		});

		await waitFor(() => {
			expect(result.current.adapter.view.phase).toBe("playing");
		});

		const firstState = result.current.adapter.historyStates[0];
		expect(firstState).toBeDefined();
		const redMove = firstState ? getLegalMoves(firstState)[0] : undefined;
		expect(redMove).toBeDefined();
		if (!redMove) return;
		await act(async () => {
			const res = await result.current.adapter.dispatchMove(redMove);
			expect(res.ok).toBe(true);
		});

		await waitFor(() => {
			expect(result.current.adapter.isOpponentThinking).toBe(true);
			expect(resolveDelayedSearch).not.toBeNull();
		});

		// Change difficulty mid-search!
		rerender({ difficulty: "master", humanSide: "red" });
		expect(cancelSpy).toHaveBeenCalled();

		// Resolve stale search response from previous match
		act(() => {
			resolveDelayedSearch?.({
				move: { kind: "normal", from: "a6", to: "a5" },
				uci: "a6a5",
				scoreCp: 0,
				depth: 1,
				nodes: 1,
				elapsedMs: 10,
				timedOut: false,
			});
		});

		expect(result.current.adapter.view.phase).toBe("setup");
		expect(result.current.adapter.view.moveHistory).toHaveLength(0);
		expect(result.current.adapter.isOpponentThinking).toBe(false);

		unmount();
	});

	it("accepts draw offer when bot last eval is losing (<= -50cp) and declines when equal/winning (AC-8)", async () => {
		const direct = new DirectBotEngineClient();
		const onDrawDeclined = vi.fn();

		const losingEvalClient: BotEngineClient = {
			selectSetup: (req) => direct.selectSetup(req),
			searchMove: async (req) => {
				const res = await direct.searchMove(req);
				return { ...res, scoreCp: -120 };
			},
			cancelPending: () => direct.cancelPending(),
			dispose: () => direct.dispose(),
		};

		const { result, unmount } = renderHook(() =>
			useBotMatchAdapter({
				difficulty: "intermediate",
				humanSide: "black",
				timeControl: null,
				locale: "en",
				seed: 19,
				minPacingMs: 0,
				onDrawDeclined,
				clientFactory: () => losingEvalClient,
			}),
		);

		await waitFor(() => {
			expect(result.current.adapter.view.setupReady.red).toBe(true);
		});

		act(() => {
			result.current.adapter.dispatchSetup({
				kind: "apply_preset",
				presetId: "sin_cha",
			});
			result.current.adapter.dispatchSetup({ kind: "lock" });
		});

		// Bot (Red) opens and caches scoreCp = -120
		await waitFor(() => {
			expect(result.current.adapter.view.moveHistory.length).toBe(1);
			expect(result.current.adapter.isOpponentThinking).toBe(false);
		});

		act(() => {
			result.current.adapter.requestDraw();
		});

		expect(onDrawDeclined).not.toHaveBeenCalled();
		expect(result.current.adapter.outcome).toEqual({
			status: "draw",
			winner: null,
			reason: "agreed",
		});

		unmount();
	});

	it("handles resignation and draw offer decline callback (AC-8)", async () => {
		const onDrawDeclined = vi.fn();
		const { result, unmount } = renderHook(() =>
			useBotMatchAdapter({
				difficulty: "intermediate",
				humanSide: "red",
				timeControl: null,
				locale: "my",
				seed: 19,
				minPacingMs: 0,
				onDrawDeclined,
				clientFactory: () => new DirectBotEngineClient(),
			}),
		);

		expect(result.current.adapter.players.black.displayName).toBe(
			"စစ်တုရင်ဘော့ · အလယ်အလတ်",
		);

		await waitFor(() => {
			expect(result.current.adapter.view.setupReady.black).toBe(true);
		});

		act(() => {
			result.current.adapter.dispatchSetup({
				kind: "apply_preset",
				presetId: "sin_cha",
			});
			result.current.adapter.dispatchSetup({ kind: "lock" });
		});

		await waitFor(() => {
			expect(result.current.adapter.view.phase).toBe("playing");
		});

		act(() => {
			result.current.adapter.requestDraw();
		});
		expect(onDrawDeclined).toHaveBeenCalledTimes(1);
		expect(result.current.adapter.outcome).toBeNull();

		act(() => {
			result.current.adapter.requestResign();
		});
		expect(result.current.adapter.outcome).toEqual({
			status: "win",
			winner: "black",
			reason: "resignation",
		});

		unmount();
	});

	it("awards human win by timeout when bot clock reaches zero (AC-9)", async () => {
		const direct = new DirectBotEngineClient();
		let now = 1_000_000;
		vi.spyOn(Date, "now").mockImplementation(() => now);

		// Never-resolving searchMove so bot clock runs down to 0
		const hangingClient: BotEngineClient = {
			selectSetup: (req) => direct.selectSetup(req),
			searchMove: () => new Promise(() => {}),
			cancelPending: () => {},
			dispose: () => direct.dispose(),
		};

		const { result, unmount } = renderHook(() =>
			useBotMatchAdapter({
				difficulty: "beginner",
				humanSide: "black",
				timeControl: "rapid_10_5",
				locale: "en",
				seed: 9,
				minPacingMs: 0,
				clientFactory: () => hangingClient,
			}),
		);

		await waitFor(() => {
			expect(result.current.adapter.view.setupReady.red).toBe(true);
		});

		act(() => {
			result.current.adapter.dispatchSetup({
				kind: "apply_preset",
				presetId: "sin_cha",
			});
			result.current.adapter.dispatchSetup({ kind: "lock" });
		});

		await waitFor(() => {
			expect(result.current.adapter.view.phase).toBe("playing");
			expect(result.current.adapter.isOpponentThinking).toBe(true);
		});

		// Advance clock past 10 minutes and let the 100ms interval tick once
		now += 600_500;
		await waitFor(() => {
			expect(result.current.adapter.outcome).toEqual({
				status: "win",
				winner: "black",
				reason: "timeout",
			});
		});
		expect(result.current.adapter.isOpponentThinking).toBe(false);

		unmount();
	});
});
