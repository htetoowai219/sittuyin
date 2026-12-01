/// <reference lib="webworker" />

import {
	searchBestMove,
	selectBotSetup,
	TranspositionTable,
} from "@sittuyin/ai";
import { fromFen } from "@sittuyin/engine";
import type { BotWorkerRequest, BotWorkerResponse } from "./bot-protocol";

declare const self: DedicatedWorkerGlobalScope;

// Bounded per-match transposition table reused across turns and cleared on new match setup
const matchTranspositionTable = new TranspositionTable();

function respond(message: BotWorkerResponse): void {
	self.postMessage(message);
}

self.addEventListener("message", (event: MessageEvent<BotWorkerRequest>) => {
	const req = event.data;
	try {
		if (req.type === "select_setup") {
			matchTranspositionTable.clear();
			const selection = selectBotSetup({
				side: req.side,
				difficulty: req.difficulty,
				seed: req.seed,
			});
			respond({
				type: "setup_result",
				requestId: req.requestId,
				selection,
			});
			return;
		}

		if (req.type === "search_move") {
			const parsed = fromFen(req.fen);
			if (!parsed.ok) {
				respond({
					type: "error",
					requestId: req.requestId,
					message: parsed.error.message,
				});
				return;
			}
			const result = searchBestMove(parsed.value, {
				difficulty: req.difficulty,
				timeBudgetMs: req.timeBudgetMs,
				historyFens: req.historyFens,
				seed: req.seed,
				transpositionTable: matchTranspositionTable,
			});
			respond({
				type: "move_result",
				requestId: req.requestId,
				result,
			});
		}
	} catch (err) {
		const requestId =
			typeof req === "object" && req !== null && "requestId" in req
				? req.requestId
				: -1;
		respond({
			type: "error",
			requestId,
			message: err instanceof Error ? err.message : "Unknown bot worker error",
		});
	}
});
