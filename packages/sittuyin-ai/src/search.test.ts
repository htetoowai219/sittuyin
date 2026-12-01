import {
	applyMove,
	applySetupAction,
	createGame,
	fromFen,
	type GameState,
	getLegalMoves,
	toFen,
	toUci,
} from "@sittuyin/engine";
import { describe, expect, it } from "vitest";
import { evaluatePosition } from "./eval.js";
import { searchBestMove, shouldAcceptDrawOffer } from "./search.js";
import { selectBotSetup } from "./setup.js";
import {
	computeZobristHash,
	DEFAULT_TT_SIZE,
	TranspositionTable,
} from "./zobrist.js";

function createPlayingGame(seed = 7): GameState {
	let state = createGame();
	for (const side of ["red", "black"] as const) {
		const sel = selectBotSetup({
			side,
			difficulty: "intermediate",
			seed: seed + (side === "red" ? 0 : 100),
		});
		for (const [sq, role] of Object.entries(sel.placements)) {
			if (!role) continue;
			const res = applySetupAction(state, side, {
				kind: "place",
				role,
				to: sq as keyof typeof sel.placements,
			});
			if (!res.ok) throw new Error(res.error.message);
			state = res.value;
		}
		const confirmed = applySetupAction(state, side, { kind: "lock" });
		if (!confirmed.ok) throw new Error(confirmed.error.message);
		state = confirmed.value;
	}
	return state;
}

describe("searchBestMove & evaluation", () => {
	it("returns a legal move across all difficulty levels from a starting position", () => {
		const state = createPlayingGame(11);
		for (const difficulty of ["beginner", "intermediate", "master"] as const) {
			const result = searchBestMove(state, {
				difficulty,
				timeBudgetMs: difficulty === "master" ? 300 : 150,
				seed: 123,
			});
			const applied = applyMove(state, result.move);
			expect(applied.ok).toBe(true);
			expect(result.uci).toBe(toUci(result.move));
			expect(result.nodes).toBeGreaterThan(0);
			expect(result.depth).toBeGreaterThanOrEqual(1);
		}
	});

	it("captures an undefended rook on both intermediate and master", () => {
		const parsed = fromFen("7k/4r3/8/8/8/8/8/K3R3 w - - 0 1");
		expect(parsed.ok).toBe(true);
		if (!parsed.ok) return;

		for (const difficulty of ["intermediate", "master"] as const) {
			const result = searchBestMove(parsed.value, {
				difficulty,
				timeBudgetMs: 300,
				seed: 1,
			});
			expect(result.uci).toBe("e1e7");
			expect(result.scoreCp).toBeGreaterThan(400);
		}
	});

	it("finds forced checkmate in 1 on master", () => {
		const parsed = fromFen("7k/R7/8/8/8/8/8/1R2K3 w - - 0 1");
		expect(parsed.ok).toBe(true);
		if (!parsed.ok) return;

		const result = searchBestMove(parsed.value, {
			difficulty: "master",
			timeBudgetMs: 300,
			seed: 1,
		});
		const next = applyMove(parsed.value, result.move);
		expect(next.ok).toBe(true);
		if (next.ok) {
			expect(next.value.outcome).toEqual({
				status: "win",
				winner: "red",
				reason: "checkmate",
			});
		}
	});

	it("finds forced ladder mate in 2 with reusable transposition table", () => {
		// Red rooks on a6 and b1, Red king on e1; Black king on h8.
		// Forced mate in 2: Rb7 (or Ra7) -> Kg8 -> Rb8# (or Ra8#).
		const parsed = fromFen("7k/8/R7/8/8/8/8/1R2K3 w - - 0 1");
		expect(parsed.ok).toBe(true);
		if (!parsed.ok) return;

		const tt = new TranspositionTable();
		const move1 = searchBestMove(parsed.value, {
			difficulty: "master",
			timeBudgetMs: 500,
			transpositionTable: tt,
			seed: 1,
		});
		expect(move1.scoreCp).toBeGreaterThan(29_000);

		const after1 = applyMove(parsed.value, move1.move);
		expect(after1.ok).toBe(true);
		if (!after1.ok) return;

		// Black replies with its forced move (Kg8)
		const blackLegal = getLegalMoves(after1.value);
		const blackReply = blackLegal[0];
		expect(blackReply).toBeDefined();
		if (!blackReply) return;
		const afterBlack = applyMove(after1.value, blackReply);
		expect(afterBlack.ok).toBe(true);
		if (!afterBlack.ok) return;

		// Red delivers checkmate on move 2 using the same TT
		const move2 = searchBestMove(afterBlack.value, {
			difficulty: "master",
			timeBudgetMs: 500,
			transpositionTable: tt,
			seed: 1,
		});
		const finalState = applyMove(afterBlack.value, move2.move);
		expect(finalState.ok).toBe(true);
		if (finalState.ok) {
			expect(finalState.value.outcome).toEqual({
				status: "win",
				winner: "red",
				reason: "checkmate",
			});
		}
	});

	it("avoids threefold repetition when winning and does not double-count root position", () => {
		// Red is up a rook (R+K vs K); even with root FEN passed twice in history,
		// Red finds a winning move instead of repeating.
		const parsed = fromFen("7k/8/8/8/8/8/R7/4K3 w - - 0 1");
		expect(parsed.ok).toBe(true);
		if (!parsed.ok) return;
		const rootFen = toFen(parsed.value);

		const result = searchBestMove(parsed.value, {
			difficulty: "master",
			timeBudgetMs: 250,
			historyFens: [rootFen],
			seed: 1,
		});
		expect(result.scoreCp).toBeGreaterThan(400);
	});

	it("returns a valid legal move under a tight 20ms timeout budget", () => {
		const state = createPlayingGame(13);
		const result = searchBestMove(state, {
			difficulty: "intermediate",
			timeBudgetMs: 20,
			seed: 4,
		});
		const applied = applyMove(state, result.move);
		expect(applied.ok).toBe(true);
	});

	it("scores Sit ke myin promotion readiness higher when general is absent", () => {
		const onSitKeMyin = fromFen("7k/8/8/3P4/8/8/8/K7 w - - 0 1");
		const behindSitKeMyin = fromFen("7k/8/8/8/3P4/8/8/K7 w - - 0 1");
		expect(onSitKeMyin.ok && behindSitKeMyin.ok).toBe(true);
		if (!onSitKeMyin.ok || !behindSitKeMyin.ok) return;

		expect(evaluatePosition(onSitKeMyin.value)).toBeGreaterThan(
			evaluatePosition(behindSitKeMyin.value) + 80,
		);
	});

	it("throws NO_LEGAL_MOVES on a checkmated terminal position", () => {
		const parsed = fromFen("1R5k/R7/8/8/8/8/8/4K3 b - - 0 1");
		expect(parsed.ok).toBe(true);
		if (!parsed.ok) return;
		expect(getLegalMoves(parsed.value)).toHaveLength(0);
		expect(() =>
			searchBestMove(parsed.value, { difficulty: "beginner" }),
		).toThrow("NO_LEGAL_MOVES");
	});

	it("computes consistent Zobrist hashes and respects TT capacity", () => {
		const state = createPlayingGame(5);
		const hashA = computeZobristHash(state);
		const hashB = computeZobristHash(state);
		expect(hashA).toBe(hashB);

		const tt = new TranspositionTable();
		expect(DEFAULT_TT_SIZE).toBe(65_536);
		tt.set(hashA, 3, 120, 0, "e3e4");
		const entry = tt.get(hashA);
		expect(entry?.score).toBe(120);
		expect(entry?.bestMoveUci).toBe("e3e4");
		tt.clear();
		expect(tt.get(hashA)).toBeUndefined();
	});

	it("evaluates draw offers based on bot eval, ply count, and null eval fallback", () => {
		const state = createPlayingGame(3);

		// Bot losing -> accept
		const losing = shouldAcceptDrawOffer(state, {
			botSide: "black",
			difficulty: "intermediate",
			lastBotEvalCp: -75,
		});
		expect(losing.accept).toBe(true);

		// Bot winning -> decline
		const winning = shouldAcceptDrawOffer(state, {
			botSide: "black",
			difficulty: "intermediate",
			lastBotEvalCp: 120,
		});
		expect(winning.accept).toBe(false);

		// Equal early (ply < 20) -> decline
		const earlyEqual = shouldAcceptDrawOffer(state, {
			botSide: "black",
			difficulty: "intermediate",
			lastBotEvalCp: 10,
		});
		expect(earlyEqual.accept).toBe(false);

		// Equal after ply 20 -> accept
		const lateState: GameState = {
			...state,
			moveHistory: Array.from({ length: 20 }, () => ({
				ply: 1,
				side: "red" as const,
				move: {
					kind: "normal" as const,
					from: "a3" as const,
					to: "a4" as const,
				},
				uci: "a3a4",
				piece: "pawn" as const,
				captured: null,
				gaveCheck: false,
				gaveCheckmate: false,
				positionKey: "test",
			})),
		};
		const lateEqual = shouldAcceptDrawOffer(lateState, {
			botSide: "black",
			difficulty: "intermediate",
			lastBotEvalCp: 15,
		});
		expect(lateEqual.accept).toBe(true);

		// Null lastBotEvalCp computes deterministic eval (Black down a rook -> accepts)
		const blackDownRook = fromFen("7k/8/8/8/8/8/8/K3R3 b - - 0 1");
		expect(blackDownRook.ok).toBe(true);
		if (blackDownRook.ok) {
			const res = shouldAcceptDrawOffer(blackDownRook.value, {
				botSide: "black",
				difficulty: "beginner",
				lastBotEvalCp: null,
			});
			expect(res.accept).toBe(true);
			expect(res.evalCp).toBeLessThan(-300);
		}
	});
});
