import {
	applyMove,
	fromFen,
	type GameState,
	getLegalMoves,
	isInCheck,
	type Move,
	squareToIndex,
	toUci,
} from "@sittuyin/engine";
import { evaluatePosition, PIECE_VALUES } from "./eval.js";
import { createSeededRng } from "./prng.js";
import {
	BOT_DIFFICULTY_CONFIGS,
	type BotSearchOptions,
	type BotSearchResult,
	type DifficultyConfig,
	type DrawOfferEvalOptions,
	type DrawOfferEvalResult,
} from "./types.js";
import {
	computeZobristHash,
	TranspositionTable,
	TT_FLAG_EXACT,
	TT_FLAG_LOWER,
	TT_FLAG_UPPER,
} from "./zobrist.js";

export const MATE_SCORE = 30_000;
const MATE_THRESHOLD = MATE_SCORE - 500;
const INFINITY_SCORE = 100_000;
const MAX_PLY = 64;

interface SearchContext {
	readonly config: DifficultyConfig;
	readonly deadlineMs: number;
	readonly tt: TranspositionTable | null;
	readonly killers: Array<[string | null, string | null]>;
	readonly repetitionCounts: Map<bigint, number>;
	nodes: number;
	timedOut: boolean;
}

interface RootCandidate {
	readonly move: Move;
	readonly uci: string;
	readonly scoreCp: number;
}

function nowMs(): number {
	const perf = (globalThis as { performance?: { now(): number } }).performance;
	return perf ? perf.now() : Date.now();
}

function toTtScore(score: number, ply: number): number {
	if (score > MATE_THRESHOLD) return score + ply;
	if (score < -MATE_THRESHOLD) return score - ply;
	return score;
}

function fromTtScore(score: number, ply: number): number {
	if (score > MATE_THRESHOLD) return score - ply;
	if (score < -MATE_THRESHOLD) return score + ply;
	return score;
}

function scoreMoveForOrdering(
	state: GameState,
	move: Move,
	uci: string,
	ttBestUci: string | null,
	killers: [string | null, string | null] | undefined,
): number {
	if (ttBestUci !== null && uci === ttBestUci) {
		return 1_000_000;
	}

	if (move.kind === "promote") {
		return 200_000;
	}

	const toIdx = squareToIndex(move.to);
	const victim = state.board[toIdx];
	if (victim) {
		const attacker =
			move.kind === "normal" ? state.board[squareToIndex(move.from)] : null;
		const victimVal = PIECE_VALUES[victim.role];
		const attackerVal = attacker ? PIECE_VALUES[attacker.role] : 100;
		return 100_000 + victimVal * 10 - attackerVal;
	}

	if (killers) {
		if (uci === killers[0]) return 50_000;
		if (uci === killers[1]) return 40_000;
	}

	// Mild central preference for quiet moves
	const rank = toIdx >> 3;
	const file = toIdx & 7;
	const centerDist = Math.abs(rank - 3.5) + Math.abs(file - 3.5);
	return Math.round(20 - centerDist * 3);
}

function orderMoves(
	state: GameState,
	moves: readonly Move[],
	ttBestUci: string | null,
	killers: [string | null, string | null] | undefined,
): Array<{ move: Move; uci: string; orderScore: number }> {
	const scored = moves.map((move) => {
		const uci = toUci(move);
		return {
			move,
			uci,
			orderScore: scoreMoveForOrdering(state, move, uci, ttBestUci, killers),
		};
	});
	scored.sort((a, b) => b.orderScore - a.orderScore);
	return scored;
}

function recordKiller(ctx: SearchContext, ply: number, uci: string): void {
	if (ply < 0 || ply >= MAX_PLY) return;
	const slot = ctx.killers[ply];
	if (!slot) return;
	if (slot[0] !== uci) {
		slot[1] = slot[0];
		slot[0] = uci;
	}
}

function checkTimeout(ctx: SearchContext): boolean {
	if (ctx.timedOut) return true;
	if ((ctx.nodes & 255) === 0 && nowMs() >= ctx.deadlineMs) {
		ctx.timedOut = true;
		return true;
	}
	return false;
}

function evaluateTerminal(state: GameState, ply: number): number | null {
	if (state.phase !== "finished" || state.outcome === null) {
		return null;
	}
	if (state.outcome.status === "draw") {
		return 0;
	}
	return state.outcome.winner === state.turn
		? MATE_SCORE - ply
		: -(MATE_SCORE - ply);
}

/**
 * Fail-soft quiescence search with bounded check-evasion depth.
 */
function quiesce(
	state: GameState,
	alphaInit: number,
	beta: number,
	ply: number,
	qDepth: number,
	ctx: SearchContext,
): number {
	ctx.nodes++;
	if (checkTimeout(ctx)) {
		return 0;
	}

	const terminal = evaluateTerminal(state, ply);
	if (terminal !== null) {
		return terminal;
	}

	const inCheck = isInCheck(state, state.turn);
	let alpha = alphaInit;
	let bestScore = -INFINITY_SCORE;

	if (!inCheck) {
		const standPat = evaluatePosition(state);
		bestScore = standPat;
		if (standPat >= beta) {
			return standPat;
		}
		if (standPat > alpha) {
			alpha = standPat;
		}
		if (qDepth >= ctx.config.maxQuiescenceDepth || ply >= MAX_PLY - 1) {
			return standPat;
		}
	} else if (
		qDepth >= ctx.config.maxQuiescenceDepth + 4 ||
		ply >= MAX_PLY - 1
	) {
		return evaluatePosition(state);
	}

	const legalMoves = getLegalMoves(state);
	if (legalMoves.length === 0) {
		return inCheck ? -(MATE_SCORE - ply) : 0;
	}

	const tacticalMoves = inCheck
		? legalMoves
		: legalMoves.filter((move) => {
				if (move.kind === "promote") return true;
				return state.board[squareToIndex(move.to)] !== null;
			});

	if (tacticalMoves.length === 0) {
		return bestScore;
	}

	const ordered = orderMoves(state, tacticalMoves, null, undefined);

	for (const item of ordered) {
		const nextResult = applyMove(state, item.move);
		if (!nextResult.ok) continue;

		const score = -quiesce(
			nextResult.value,
			-beta,
			-alpha,
			ply + 1,
			qDepth + 1,
			ctx,
		);
		if (ctx.timedOut) {
			return 0;
		}
		if (score > bestScore) {
			bestScore = score;
		}
		if (score >= beta) {
			return score;
		}
		if (score > alpha) {
			alpha = score;
		}
	}

	return bestScore;
}

function negamax(
	state: GameState,
	depth: number,
	alphaInit: number,
	beta: number,
	ply: number,
	ctx: SearchContext,
): number {
	ctx.nodes++;
	if (checkTimeout(ctx)) {
		return 0;
	}

	const terminal = evaluateTerminal(state, ply);
	if (terminal !== null) {
		return terminal;
	}

	// Fast Zobrist-based threefold repetition check (ply > 0)
	const hash = computeZobristHash(state);
	if (ply > 0) {
		const seen = ctx.repetitionCounts.get(hash) ?? 0;
		if (seen >= 2) {
			return 0;
		}
	}

	const origAlpha = alphaInit;
	let alpha = alphaInit;
	let ttBestUci: string | null = null;

	if (ctx.tt) {
		const ttEntry = ctx.tt.get(hash);
		if (ttEntry) {
			ttBestUci = ttEntry.bestMoveUci;
			if (ttEntry.depth >= depth) {
				const ttScore = fromTtScore(ttEntry.score, ply);
				if (ttEntry.flag === TT_FLAG_EXACT) {
					return ttScore;
				}
				if (ttEntry.flag === TT_FLAG_LOWER && ttScore >= beta) {
					return ttScore;
				}
				if (ttEntry.flag === TT_FLAG_UPPER && ttScore <= alpha) {
					return ttScore;
				}
			}
		}
	}

	if (depth <= 0 || ply >= MAX_PLY - 1) {
		if (ctx.config.useQuiescence) {
			return quiesce(state, alpha, beta, ply, 0, ctx);
		}
		return evaluatePosition(state);
	}

	const legalMoves = getLegalMoves(state);
	if (legalMoves.length === 0) {
		return isInCheck(state, state.turn) ? -(MATE_SCORE - ply) : 0;
	}

	const ordered = orderMoves(state, legalMoves, ttBestUci, ctx.killers[ply]);

	if (ply > 0) {
		ctx.repetitionCounts.set(hash, (ctx.repetitionCounts.get(hash) ?? 0) + 1);
	}

	let bestScore = -INFINITY_SCORE;
	let bestMoveUci: string | null = ordered[0]?.uci ?? null;

	for (const item of ordered) {
		const nextResult = applyMove(state, item.move);
		if (!nextResult.ok) continue;

		const score = -negamax(
			nextResult.value,
			depth - 1,
			-beta,
			-alpha,
			ply + 1,
			ctx,
		);

		if (ctx.timedOut) {
			if (ply > 0) {
				const prev = (ctx.repetitionCounts.get(hash) ?? 1) - 1;
				if (prev <= 0) ctx.repetitionCounts.delete(hash);
				else ctx.repetitionCounts.set(hash, prev);
			}
			return 0;
		}

		if (score > bestScore) {
			bestScore = score;
			bestMoveUci = item.uci;
		}

		if (score > alpha) {
			alpha = score;
		}

		if (alpha >= beta) {
			// Record quiet killer move on beta cutoff
			const isCapture = state.board[squareToIndex(item.move.to)] !== null;
			if (!isCapture && item.move.kind !== "promote") {
				recordKiller(ctx, ply, item.uci);
			}
			break;
		}
	}

	if (ply > 0) {
		const prev = (ctx.repetitionCounts.get(hash) ?? 1) - 1;
		if (prev <= 0) ctx.repetitionCounts.delete(hash);
		else ctx.repetitionCounts.set(hash, prev);
	}

	if (ctx.tt) {
		const flag =
			bestScore <= origAlpha
				? TT_FLAG_UPPER
				: bestScore >= beta
					? TT_FLAG_LOWER
					: TT_FLAG_EXACT;
		ctx.tt.set(hash, depth, toTtScore(bestScore, ply), flag, bestMoveUci);
	}

	return bestScore;
}

function selectMoveFromCandidates(
	candidates: readonly RootCandidate[],
	config: DifficultyConfig,
	deterministic: boolean,
	seed?: number,
): RootCandidate {
	const best = candidates[0];
	if (!best) {
		throw new Error("NO_LEGAL_MOVES");
	}

	if (
		deterministic ||
		config.topK <= 1 ||
		config.randomWindowCp <= 0 ||
		candidates.length === 1
	) {
		return best;
	}

	// Never randomize away from a forced mate win, and never randomize into a forced mate loss
	if (best.scoreCp >= MATE_THRESHOLD) {
		return best;
	}

	const eligible = candidates
		.slice(0, config.topK)
		.filter(
			(candidate) =>
				best.scoreCp - candidate.scoreCp <= config.randomWindowCp &&
				candidate.scoreCp > -MATE_THRESHOLD,
		);

	if (eligible.length <= 1) {
		return best;
	}

	const rng = createSeededRng(seed);
	const temp = Math.max(1, config.temperatureCp);
	const weights = eligible.map((candidate) =>
		Math.exp((candidate.scoreCp - best.scoreCp) / temp),
	);
	const totalWeight = weights.reduce((sum, w) => sum + w, 0);

	let threshold = rng() * totalWeight;
	for (let i = 0; i < eligible.length; i++) {
		threshold -= weights[i] ?? 0;
		if (threshold <= 0) {
			return eligible[i] ?? best;
		}
	}

	return eligible[eligible.length - 1] ?? best;
}

/**
 * Searches for the best legal Sittuyin move for `state.turn` using iterative
 * deepening negamax alpha-beta with fail-soft quiescence, Zobrist TT, and difficulty tuning.
 */
export function searchBestMove(
	state: GameState,
	options: BotSearchOptions,
): BotSearchResult {
	const startMs = nowMs();
	const config = BOT_DIFFICULTY_CONFIGS[options.difficulty];
	const budgetMs = Math.max(
		20,
		options.timeBudgetMs ?? config.baseTimeBudgetMs,
	);
	const deterministic = options.deterministic === true;

	const legalMoves = getLegalMoves(state);
	if (legalMoves.length === 0) {
		throw new Error("NO_LEGAL_MOVES");
	}

	// Fast path: single legal move (still respects terminal mate score)
	if (legalMoves.length === 1) {
		const onlyMove = legalMoves[0] as Move;
		const next = applyMove(state, onlyMove);
		let scoreCp = evaluatePosition(state);
		if (next.ok) {
			const term = evaluateTerminal(next.value, 1);
			scoreCp = term !== null ? -term : -evaluatePosition(next.value);
		}
		return {
			move: onlyMove,
			uci: toUci(onlyMove),
			scoreCp,
			depth: 1,
			nodes: 1,
			elapsedMs: Math.max(0, Math.round(nowMs() - startMs)),
			timedOut: false,
		};
	}

	// Build Zobrist repetition table from prior history (defensively avoiding double-counting root)
	const rootHash = computeZobristHash(state);
	const repetitionCounts = new Map<bigint, number>();
	let lastHistoryHash: bigint | null = null;

	if (options.historyFens) {
		for (const fen of options.historyFens) {
			const parsed = fromFen(fen);
			if (!parsed.ok) continue;
			const h = computeZobristHash(parsed.value);
			repetitionCounts.set(h, (repetitionCounts.get(h) ?? 0) + 1);
			lastHistoryHash = h;
		}
	}
	if (lastHistoryHash !== rootHash) {
		repetitionCounts.set(rootHash, (repetitionCounts.get(rootHash) ?? 0) + 1);
	}

	const tt = config.useTranspositionTable
		? (options.transpositionTable ?? new TranspositionTable())
		: null;

	const ctx: SearchContext = {
		config,
		deadlineMs: startMs + budgetMs,
		tt,
		killers: Array.from({ length: MAX_PLY }, () => [null, null]),
		repetitionCounts,
		nodes: 0,
		timedOut: false,
	};

	let completedDepth = 0;
	let bestCandidates: RootCandidate[] = [];
	let prevBestUci: string | null = null;
	const needsWideRootWindow =
		!deterministic && config.topK > 1 && config.randomWindowCp > 0;

	for (let depth = 1; depth <= config.maxDepth; depth++) {
		const orderedRoot = orderMoves(
			state,
			legalMoves,
			prevBestUci,
			ctx.killers[0],
		);
		const iterationCandidates: RootCandidate[] = [];
		let alpha = -INFINITY_SCORE;
		const beta = INFINITY_SCORE;
		let aborted = false;

		for (const item of orderedRoot) {
			const nextResult = applyMove(state, item.move);
			if (!nextResult.ok) continue;

			// When topK variety is enabled, keep root search window wide enough at EVERY
			// depth so any move within randomWindowCp of alpha receives an exact score
			// (while worse moves fail strictly below alpha - randomWindowCp).
			const searchAlpha =
				needsWideRootWindow && alpha > -INFINITY_SCORE
					? Math.max(-INFINITY_SCORE, alpha - config.randomWindowCp - 1)
					: alpha;

			const score = -negamax(
				nextResult.value,
				depth - 1,
				-beta,
				-searchAlpha,
				1,
				ctx,
			);

			if (ctx.timedOut) {
				aborted = true;
				break;
			}

			iterationCandidates.push({
				move: item.move,
				uci: item.uci,
				scoreCp: score,
			});

			if (score > alpha) {
				alpha = score;
			}
		}

		if (aborted) {
			// If depth 1 timed out partway, salvage only the moves that actually finished
			if (
				depth === 1 &&
				iterationCandidates.length > 0 &&
				bestCandidates.length === 0
			) {
				iterationCandidates.sort((a, b) => b.scoreCp - a.scoreCp);
				bestCandidates = iterationCandidates;
				completedDepth = 1;
			}
			break;
		}

		if (iterationCandidates.length > 0) {
			iterationCandidates.sort((a, b) => b.scoreCp - a.scoreCp);
			bestCandidates = iterationCandidates;
			completedDepth = depth;
			prevBestUci = iterationCandidates[0]?.uci ?? null;

			// Stop early if forced mate found
			if ((iterationCandidates[0]?.scoreCp ?? 0) >= MATE_THRESHOLD) {
				break;
			}
		}

		if (nowMs() >= ctx.deadlineMs) {
			ctx.timedOut = true;
			break;
		}
	}

	// Fallback if depth 1 timed out before even the first root move finished
	if (bestCandidates.length === 0) {
		const fallbackMove = legalMoves[0] as Move;
		return {
			move: fallbackMove,
			uci: toUci(fallbackMove),
			scoreCp: evaluatePosition(state),
			depth: 1,
			nodes: Math.max(1, ctx.nodes),
			elapsedMs: Math.max(0, Math.round(nowMs() - startMs)),
			timedOut: true,
		};
	}

	const chosen = selectMoveFromCandidates(
		bestCandidates,
		config,
		deterministic,
		options.seed,
	);

	return {
		move: chosen.move,
		uci: chosen.uci,
		scoreCp: chosen.scoreCp,
		depth: Math.max(1, completedDepth),
		nodes: ctx.nodes,
		elapsedMs: Math.max(0, Math.round(nowMs() - startMs)),
		timedOut: ctx.timedOut,
	};
}

/**
 * Decides whether the bot should accept a human draw offer based on the bot's
 * centipawn evaluation (accepts if losing by >= 50cp or dead drawn after ply 20).
 */
export function shouldAcceptDrawOffer(
	state: GameState,
	options: DrawOfferEvalOptions,
): DrawOfferEvalResult {
	let botEvalCp = options.lastBotEvalCp;

	if (botEvalCp === null) {
		if (state.phase === "playing" && getLegalMoves(state).length > 0) {
			const quick = searchBestMove(state, {
				difficulty: options.difficulty,
				timeBudgetMs: 150,
				deterministic: true,
			});
			botEvalCp =
				state.turn === options.botSide ? quick.scoreCp : -quick.scoreCp;
		} else {
			const rawEval = evaluatePosition(state);
			botEvalCp = state.turn === options.botSide ? rawEval : -rawEval;
		}
	}

	const ply = state.moveHistory.length;
	const isLosing = botEvalCp <= -50;
	const isDeadDrawn = ply >= 20 && Math.abs(botEvalCp) <= 25;

	return {
		accept: isLosing || isDeadDrawn,
		evalCp: botEvalCp,
	};
}
