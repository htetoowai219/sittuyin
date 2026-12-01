import type {
	BotDifficulty,
	BotSearchResult,
	BotSetupSelection,
} from "@sittuyin/ai";
import type { Side } from "@sittuyin/engine";

export type BotWorkerRequest =
	| {
			readonly type: "select_setup";
			readonly requestId: number;
			readonly side: Side;
			readonly difficulty: BotDifficulty;
			readonly seed?: number;
	  }
	| {
			readonly type: "search_move";
			readonly requestId: number;
			readonly fen: string;
			readonly historyFens: readonly string[];
			readonly difficulty: BotDifficulty;
			readonly timeBudgetMs: number;
			readonly seed?: number;
	  };

export type BotWorkerResponse =
	| {
			readonly type: "setup_result";
			readonly requestId: number;
			readonly selection: BotSetupSelection;
	  }
	| {
			readonly type: "move_result";
			readonly requestId: number;
			readonly result: BotSearchResult;
	  }
	| {
			readonly type: "error";
			readonly requestId: number;
			readonly message: string;
	  };

export interface SelectSetupRequest {
	readonly side: Side;
	readonly difficulty: BotDifficulty;
	readonly seed?: number;
}

export interface SearchMoveRequest {
	readonly fen: string;
	readonly historyFens: readonly string[];
	readonly difficulty: BotDifficulty;
	readonly timeBudgetMs: number;
	readonly seed?: number;
}

export interface BotEngineClient {
	selectSetup(req: SelectSetupRequest): Promise<BotSetupSelection>;
	searchMove(req: SearchMoveRequest): Promise<BotSearchResult>;
	cancelPending(): void;
	dispose(): void;
}
