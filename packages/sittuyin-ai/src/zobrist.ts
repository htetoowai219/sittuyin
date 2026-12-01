import type { GameState, PieceRole, Side } from "@sittuyin/engine";

const ROLE_TO_INDEX: Readonly<Record<PieceRole, number>> = {
	king: 0,
	general: 1,
	rook: 2,
	elephant: 3,
	knight: 4,
	pawn: 5,
};

const SIDE_TO_INDEX: Readonly<Record<Side, number>> = {
	red: 0,
	black: 1,
};

const MASK_64 = (1n << 64n) - 1n;

/** Deterministic SplitMix64 generator for Zobrist keys. */
function createSplitMix64(seed: bigint): () => bigint {
	let state = seed & MASK_64;
	return () => {
		state = (state + 0x9e3779b97f4a7c15n) & MASK_64;
		let z = state;
		z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK_64;
		z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & MASK_64;
		return (z ^ (z >> 31n)) & MASK_64;
	};
}

const nextKey = createSplitMix64(0x5177_0140_2026_1201n);

// 2 sides * 6 roles * 64 squares = 768 keys
const PIECE_KEYS: readonly bigint[] = Array.from({ length: 2 * 6 * 64 }, () =>
	nextKey(),
);
const BLACK_TO_MOVE_KEY = nextKey();

export function computeZobristHash(state: GameState): bigint {
	let hash = 0n;
	const board = state.board;

	for (let idx = 0; idx < 64; idx++) {
		const piece = board[idx];
		if (!piece) continue;
		const sideIdx = SIDE_TO_INDEX[piece.side];
		const roleIdx = ROLE_TO_INDEX[piece.role];
		const key = PIECE_KEYS[(sideIdx * 6 + roleIdx) * 64 + idx] ?? 0n;
		hash ^= key;
	}

	if (state.turn === "black") {
		hash ^= BLACK_TO_MOVE_KEY;
	}

	return hash;
}

export const TT_FLAG_EXACT = 0;
export const TT_FLAG_LOWER = 1;
export const TT_FLAG_UPPER = 2;
export type TTFlag =
	| typeof TT_FLAG_EXACT
	| typeof TT_FLAG_LOWER
	| typeof TT_FLAG_UPPER;

export interface TTEntry {
	hash: bigint;
	depth: number;
	score: number;
	flag: TTFlag;
	bestMoveUci: string | null;
}

export const DEFAULT_TT_SIZE = 65_536; // 2^16 entries (strictly bounded)
const TT_MASK = BigInt(DEFAULT_TT_SIZE - 1);

export class TranspositionTable {
	private readonly entries: Array<TTEntry | undefined>;

	constructor() {
		this.entries = new Array<TTEntry | undefined>(DEFAULT_TT_SIZE);
	}

	get(hash: bigint): TTEntry | undefined {
		const idx = Number(hash & TT_MASK);
		const entry = this.entries[idx];
		if (entry && entry.hash === hash) {
			return entry;
		}
		return undefined;
	}

	set(
		hash: bigint,
		depth: number,
		score: number,
		flag: TTFlag,
		bestMoveUci: string | null,
	): void {
		const idx = Number(hash & TT_MASK);
		const existing = this.entries[idx];
		// Depth-preferred replacement (always replace if empty, same hash, or deeper/equal depth)
		if (!existing || existing.hash === hash || depth >= existing.depth) {
			this.entries[idx] = { hash, depth, score, flag, bestMoveUci };
		}
	}

	clear(): void {
		this.entries.fill(undefined);
	}
}
