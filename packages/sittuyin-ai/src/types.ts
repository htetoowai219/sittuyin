import type {
	Move,
	OpeningPresetId,
	SetupPlacements,
	Side,
} from "@sittuyin/engine";
import type { TranspositionTable } from "./zobrist.js";

export type BotDifficulty = "beginner" | "intermediate" | "master";

export type BotSetupStrategy = "random" | "preset" | "master_variation";

export interface BotSetupSelection {
	readonly placements: SetupPlacements;
	readonly strategy: BotSetupStrategy;
	readonly presetId: OpeningPresetId | null;
}

export interface SelectBotSetupParams {
	readonly side: Side;
	readonly difficulty: BotDifficulty;
	readonly seed?: number;
}

export interface BotSearchOptions {
	readonly difficulty: BotDifficulty;
	readonly timeBudgetMs?: number;
	readonly historyFens?: readonly string[];
	readonly seed?: number;
	/** Optional reusable bounded transposition table persisted across turns in a match. */
	readonly transpositionTable?: TranspositionTable;
	/** Force deterministic best-move selection (used by draw evaluation). */
	readonly deterministic?: boolean;
}

export interface BotSearchResult {
	readonly move: Move;
	readonly uci: string;
	/** Centipawn score from the side-to-move (bot) perspective. */
	readonly scoreCp: number;
	readonly depth: number;
	readonly nodes: number;
	readonly elapsedMs: number;
	readonly timedOut: boolean;
}

export interface DrawOfferEvalOptions {
	readonly botSide: Side;
	readonly difficulty: BotDifficulty;
	readonly lastBotEvalCp: number | null;
}

export interface DrawOfferEvalResult {
	readonly accept: boolean;
	readonly evalCp: number;
}

export interface DifficultyConfig {
	readonly maxDepth: number;
	readonly baseTimeBudgetMs: number;
	readonly useQuiescence: boolean;
	readonly maxQuiescenceDepth: number;
	readonly useTranspositionTable: boolean;
	/** Top-K candidate pool size for variety/humanization. */
	readonly topK: number;
	/** Centipawn window from best move eligible for randomized selection. */
	readonly randomWindowCp: number;
	/** Softmax temperature in centipawns (0 = deterministic). */
	readonly temperatureCp: number;
}

export const BOT_DIFFICULTY_CONFIGS: Readonly<
	Record<BotDifficulty, DifficultyConfig>
> = {
	beginner: {
		maxDepth: 2,
		baseTimeBudgetMs: 150,
		useQuiescence: false,
		maxQuiescenceDepth: 0,
		useTranspositionTable: false,
		topK: 3,
		randomWindowCp: 180,
		temperatureCp: 90,
	},
	intermediate: {
		maxDepth: 4,
		baseTimeBudgetMs: 600,
		useQuiescence: true,
		maxQuiescenceDepth: 4,
		useTranspositionTable: true,
		topK: 2,
		randomWindowCp: 35,
		temperatureCp: 20,
	},
	master: {
		maxDepth: 6,
		baseTimeBudgetMs: 2000,
		useQuiescence: true,
		maxQuiescenceDepth: 6,
		useTranspositionTable: true,
		topK: 1,
		randomWindowCp: 0,
		temperatureCp: 0,
	},
};
