import {
	type GameState,
	type PieceRole,
	SIT_KE_MYIN_SQUARES,
	type Side,
	squareToIndex,
} from "@sittuyin/engine";

export const PIECE_VALUES: Readonly<Record<PieceRole, number>> = {
	pawn: 100,
	elephant: 320,
	general: 340,
	knight: 360,
	rook: 520,
	king: 0,
};

// Piece-square tables from Red's perspective (index 0 = a1, rank 0..7, file 0..7).
// For Black, rank is mirrored: mirrorIndex = (7 - rank) * 8 + file.

const PAWN_PST: readonly number[] = [
	0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 5, 5, 10, 12, 12, 10, 5, 5, 8,
	12, 16, 20, 20, 16, 12, 8, 12, 16, 22, 28, 28, 22, 16, 12, 16, 22, 28, 24, 24,
	28, 22, 16, 18, 26, 20, 18, 18, 20, 26, 18, 20, 15, 12, 10, 10, 12, 15, 20,
];

const GENERAL_PST: readonly number[] = [
	-15, -10, -8, -5, -5, -8, -10, -15, -10, 0, 6, 10, 10, 6, 0, -10, -8, 8, 16,
	22, 22, 16, 8, -8, -5, 12, 22, 28, 28, 22, 12, -5, -5, 12, 22, 28, 28, 22, 12,
	-5, -8, 8, 16, 20, 20, 16, 8, -8, -10, 0, 6, 8, 8, 6, 0, -10, -15, -10, -8,
	-5, -5, -8, -10, -15,
];

const ELEPHANT_PST: readonly number[] = [
	-14, -8, -4, -2, -2, -4, -8, -14, -8, 2, 8, 10, 10, 8, 2, -8, -4, 10, 18, 22,
	22, 18, 10, -4, -2, 12, 22, 26, 26, 22, 12, -2, -2, 12, 22, 26, 26, 22, 12,
	-2, -4, 8, 16, 20, 20, 16, 8, -4, -8, 2, 6, 8, 8, 6, 2, -8, -14, -10, -8, -6,
	-6, -8, -10, -14,
];

const KNIGHT_PST: readonly number[] = [
	-28, -18, -10, -8, -8, -10, -18, -28, -18, -4, 4, 8, 8, 4, -4, -18, -10, 8,
	18, 22, 22, 18, 8, -10, -8, 12, 22, 28, 28, 22, 12, -8, -8, 12, 24, 30, 30,
	24, 12, -8, -10, 8, 18, 22, 22, 18, 8, -10, -18, -4, 4, 6, 6, 4, -4, -18, -28,
	-18, -10, -8, -8, -10, -18, -28,
];

const ROOK_PST: readonly number[] = [
	0, 4, 8, 12, 12, 8, 4, 0, -4, 2, 6, 10, 10, 6, 2, -4, -2, 4, 8, 10, 10, 8, 4,
	-2, 0, 6, 10, 12, 12, 10, 6, 0, 4, 10, 14, 16, 16, 14, 10, 4, 8, 14, 18, 20,
	20, 18, 14, 8, 14, 20, 22, 24, 24, 22, 20, 14, 10, 14, 16, 18, 18, 16, 14, 10,
];

const KING_PST: readonly number[] = [
	16, 22, 16, 4, 4, 16, 22, 16, 12, 16, 10, 0, 0, 10, 16, 12, -6, -4, -8, -12,
	-12, -8, -4, -6, -14, -12, -16, -20, -20, -16, -12, -14, -20, -18, -22, -26,
	-26, -22, -18, -20, -24, -22, -26, -30, -30, -26, -22, -24, -28, -26, -28,
	-32, -32, -28, -26, -28, -32, -30, -32, -36, -36, -32, -30, -32,
];

const PST_BY_ROLE: Readonly<Record<PieceRole, readonly number[]>> = {
	pawn: PAWN_PST,
	general: GENERAL_PST,
	elephant: ELEPHANT_PST,
	knight: KNIGHT_PST,
	rook: ROOK_PST,
	king: KING_PST,
};

// Precomputed Sit ke myin square lookup tables (64-element bit-flag arrays for O(1) zero-alloc checks)
const RED_SIT_KE_MYIN_FLAGS = new Uint8Array(64);
const BLACK_SIT_KE_MYIN_FLAGS = new Uint8Array(64);
const RED_APPROACH_FLAGS = new Uint8Array(64);
const BLACK_APPROACH_FLAGS = new Uint8Array(64);

for (const sq of SIT_KE_MYIN_SQUARES.red) {
	const idx = squareToIndex(sq);
	RED_SIT_KE_MYIN_FLAGS[idx] = 1;
	if (idx >= 8) RED_APPROACH_FLAGS[idx - 8] = 1;
}
for (const sq of SIT_KE_MYIN_SQUARES.black) {
	const idx = squareToIndex(sq);
	BLACK_SIT_KE_MYIN_FLAGS[idx] = 1;
	if (idx < 56) BLACK_APPROACH_FLAGS[idx + 8] = 1;
}

// Reusable scratch buffers to eliminate per-leaf GC pressure in evaluatePosition
const SCRATCH_RED_PAWNS_ON_FILE = new Uint8Array(8);
const SCRATCH_BLACK_PAWNS_ON_FILE = new Uint8Array(8);
const SCRATCH_RED_PAWN_INDICES = new Uint8Array(16);
const SCRATCH_BLACK_PAWN_INDICES = new Uint8Array(16);
const SCRATCH_RED_ROOK_FILES = new Uint8Array(8);
const SCRATCH_BLACK_ROOK_FILES = new Uint8Array(8);

const KNIGHT_DELTAS: readonly [number, number][] = [
	[-2, -1],
	[-2, 1],
	[-1, -2],
	[-1, 2],
	[1, -2],
	[1, 2],
	[2, -1],
	[2, 1],
];

const DIAGONAL_DELTAS: readonly [number, number][] = [
	[-1, -1],
	[-1, 1],
	[1, -1],
	[1, 1],
];

const ORTHOGONAL_DELTAS: readonly [number, number][] = [
	[-1, 0],
	[1, 0],
	[0, -1],
	[0, 1],
];

function getPstBonus(role: PieceRole, side: Side, index: number): number {
	const table = PST_BY_ROLE[role];
	const lookupIdx =
		side === "red" ? index : ((7 - (index >> 3)) << 3) | (index & 7);
	return table[lookupIdx] ?? 0;
}

function countStepMobility(
	board: GameState["board"],
	idx: number,
	side: Side,
	deltas: readonly [number, number][],
): number {
	const rank = idx >> 3;
	const file = idx & 7;
	let count = 0;
	for (let i = 0; i < deltas.length; i++) {
		const delta = deltas[i];
		if (!delta) continue;
		const r = rank + delta[0];
		const f = file + delta[1];
		if (r < 0 || r > 7 || f < 0 || f > 7) continue;
		const target = board[(r << 3) | f];
		if (!target || target.side !== side) {
			count++;
		}
	}
	return count;
}

function countRookMobility(
	board: GameState["board"],
	idx: number,
	side: Side,
): number {
	const rank = idx >> 3;
	const file = idx & 7;
	let count = 0;
	for (let i = 0; i < ORTHOGONAL_DELTAS.length; i++) {
		const delta = ORTHOGONAL_DELTAS[i];
		if (!delta) continue;
		let r = rank + delta[0];
		let f = file + delta[1];
		while (r >= 0 && r <= 7 && f >= 0 && f <= 7) {
			const target = board[(r << 3) | f];
			if (!target) {
				count++;
			} else {
				if (target.side !== side) {
					count++;
				}
				break;
			}
			r += delta[0];
			f += delta[1];
		}
	}
	return count;
}

/**
 * Evaluates a Sittuyin board position in centipawns from `state.turn`'s perspective.
 * Covers material, piece-square tables, Sit ke myin promotion readiness,
 * rook open files, king safety, and lightweight officer mobility.
 */
export function evaluatePosition(state: GameState): number {
	const board = state.board;

	let redScore = 0;
	let blackScore = 0;

	let redGenerals = 0;
	let blackGenerals = 0;
	let redRooks = 0;
	let blackRooks = 0;
	let redKingIdx = -1;
	let blackKingIdx = -1;

	SCRATCH_RED_PAWNS_ON_FILE.fill(0);
	SCRATCH_BLACK_PAWNS_ON_FILE.fill(0);
	let redPawnCount = 0;
	let blackPawnCount = 0;
	let redRookCount = 0;
	let blackRookCount = 0;

	for (let idx = 0; idx < 64; idx++) {
		const piece = board[idx];
		if (!piece) continue;

		const file = idx & 7;
		let val =
			PIECE_VALUES[piece.role] + getPstBonus(piece.role, piece.side, idx);

		// Lightweight zero-allocation mobility bonus
		if (piece.role === "knight") {
			val += countStepMobility(board, idx, piece.side, KNIGHT_DELTAS) * 3;
		} else if (piece.role === "general") {
			val += countStepMobility(board, idx, piece.side, DIAGONAL_DELTAS) * 4;
		} else if (piece.role === "elephant") {
			const forwardRank = (idx >> 3) + (piece.side === "red" ? 1 : -1);
			let mob = countStepMobility(board, idx, piece.side, DIAGONAL_DELTAS);
			if (forwardRank >= 0 && forwardRank <= 7) {
				const fwd = board[(forwardRank << 3) | file];
				if (!fwd || fwd.side !== piece.side) mob++;
			}
			val += mob * 3;
		} else if (piece.role === "rook") {
			val += countRookMobility(board, idx, piece.side) * 3;
		}

		if (piece.side === "red") {
			redScore += val;
			if (piece.role === "general") redGenerals++;
			else if (piece.role === "king") redKingIdx = idx;
			else if (piece.role === "pawn") {
				SCRATCH_RED_PAWNS_ON_FILE[file] =
					(SCRATCH_RED_PAWNS_ON_FILE[file] ?? 0) + 1;
				SCRATCH_RED_PAWN_INDICES[redPawnCount++] = idx;
			} else if (piece.role === "rook") {
				redRooks++;
				SCRATCH_RED_ROOK_FILES[redRookCount++] = file;
			}
		} else {
			blackScore += val;
			if (piece.role === "general") blackGenerals++;
			else if (piece.role === "king") blackKingIdx = idx;
			else if (piece.role === "pawn") {
				SCRATCH_BLACK_PAWNS_ON_FILE[file] =
					(SCRATCH_BLACK_PAWNS_ON_FILE[file] ?? 0) + 1;
				SCRATCH_BLACK_PAWN_INDICES[blackPawnCount++] = idx;
			} else if (piece.role === "rook") {
				blackRooks++;
				SCRATCH_BLACK_ROOK_FILES[blackRookCount++] = file;
			}
		}
	}

	// Sit ke myin promotion readiness & proximity bonuses
	const redNeedsGeneral = redGenerals === 0;
	for (let i = 0; i < redPawnCount; i++) {
		const idx = SCRATCH_RED_PAWN_INDICES[i] ?? 0;
		if (RED_SIT_KE_MYIN_FLAGS[idx] === 1) {
			redScore += redNeedsGeneral ? 140 : 25;
		} else if (redNeedsGeneral && RED_APPROACH_FLAGS[idx] === 1) {
			redScore += 45;
		}
	}

	const blackNeedsGeneral = blackGenerals === 0;
	for (let i = 0; i < blackPawnCount; i++) {
		const idx = SCRATCH_BLACK_PAWN_INDICES[i] ?? 0;
		if (BLACK_SIT_KE_MYIN_FLAGS[idx] === 1) {
			blackScore += blackNeedsGeneral ? 140 : 25;
		} else if (blackNeedsGeneral && BLACK_APPROACH_FLAGS[idx] === 1) {
			blackScore += 45;
		}
	}

	// Last-pawn promotion anywhere rule bonus
	if (state.rules.allowLastPawnPromoteAnywhere) {
		if (redNeedsGeneral && redPawnCount === 1) {
			redScore += 110;
		}
		if (blackNeedsGeneral && blackPawnCount === 1) {
			blackScore += 110;
		}
	}

	// Rook open / semi-open file bonuses
	for (let i = 0; i < redRookCount; i++) {
		const file = SCRATCH_RED_ROOK_FILES[i] ?? 0;
		const ownPawns = SCRATCH_RED_PAWNS_ON_FILE[file] ?? 0;
		const oppPawns = SCRATCH_BLACK_PAWNS_ON_FILE[file] ?? 0;
		if (ownPawns === 0) {
			redScore += oppPawns === 0 ? 32 : 18;
		}
	}
	for (let i = 0; i < blackRookCount; i++) {
		const file = SCRATCH_BLACK_ROOK_FILES[i] ?? 0;
		const ownPawns = SCRATCH_BLACK_PAWNS_ON_FILE[file] ?? 0;
		const oppPawns = SCRATCH_RED_PAWNS_ON_FILE[file] ?? 0;
		if (ownPawns === 0) {
			blackScore += oppPawns === 0 ? 32 : 18;
		}
	}

	// King shelter (adjacent friendly defenders when opponent still has rooks)
	if (redKingIdx >= 0 && blackRooks > 0) {
		redScore += countKingDefenders(board, redKingIdx, "red") * 12;
	}
	if (blackKingIdx >= 0 && redRooks > 0) {
		blackScore += countKingDefenders(board, blackKingIdx, "black") * 12;
	}

	const diff = redScore - blackScore;
	return state.turn === "red" ? diff : -diff;
}

function countKingDefenders(
	board: GameState["board"],
	kingIdx: number,
	side: Side,
): number {
	const rank = kingIdx >> 3;
	const file = kingIdx & 7;
	let defenders = 0;

	for (let dr = -1; dr <= 1; dr++) {
		const r = rank + dr;
		if (r < 0 || r > 7) continue;
		for (let df = -1; df <= 1; df++) {
			if (dr === 0 && df === 0) continue;
			const f = file + df;
			if (f < 0 || f > 7) continue;
			const piece = board[(r << 3) | f];
			if (piece && piece.side === side) {
				defenders++;
				if (defenders >= 3) return 3;
			}
		}
	}
	return defenders;
}
