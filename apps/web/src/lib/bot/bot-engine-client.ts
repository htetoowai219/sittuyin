import {
	type BotSearchResult,
	type BotSetupSelection,
	searchBestMove,
	selectBotSetup,
	TranspositionTable,
} from "@sittuyin/ai";
import { fromFen } from "@sittuyin/engine";
import type {
	BotEngineClient,
	BotWorkerRequest,
	BotWorkerResponse,
	SearchMoveRequest,
	SelectSetupRequest,
} from "./bot-protocol";

export interface WorkerLike {
	postMessage(message: BotWorkerRequest): void;
	terminate(): void;
	addEventListener(
		type: "message",
		listener: (event: MessageEvent<BotWorkerResponse>) => void,
	): void;
	addEventListener(type: "error", listener: (event: ErrorEvent) => void): void;
}

interface PendingRequest<T> {
	readonly resolve: (value: T) => void;
	readonly reject: (reason: Error) => void;
	readonly timeoutId: ReturnType<typeof setTimeout>;
}

const CANCELLED_ERROR_CODE = "BOT_REQUEST_CANCELLED";
const EMERGENCY_FALLBACK_BUDGET_MS = 80;

/**
 * Synchronous-engine async fallback used when Web Workers are unavailable
 * (SSR, Node tests, or restricted browsers) or after a worker failure.
 */
export class DirectBotEngineClient implements BotEngineClient {
	private disposed = false;
	private generation = 0;
	private readonly tt = new TranspositionTable();

	selectSetup(req: SelectSetupRequest): Promise<BotSetupSelection> {
		const gen = this.generation;
		return new Promise((resolve, reject) => {
			setTimeout(() => {
				if (this.disposed) {
					reject(new Error("BOT_CLIENT_DISPOSED"));
					return;
				}
				if (gen !== this.generation) {
					reject(new Error(CANCELLED_ERROR_CODE));
					return;
				}
				try {
					this.tt.clear();
					resolve(
						selectBotSetup({
							side: req.side,
							difficulty: req.difficulty,
							seed: req.seed,
						}),
					);
				} catch (err) {
					reject(err instanceof Error ? err : new Error("Direct setup failed"));
				}
			}, 0);
		});
	}

	searchMove(req: SearchMoveRequest): Promise<BotSearchResult> {
		const gen = this.generation;
		return new Promise((resolve, reject) => {
			setTimeout(() => {
				if (this.disposed) {
					reject(new Error("BOT_CLIENT_DISPOSED"));
					return;
				}
				if (gen !== this.generation) {
					reject(new Error(CANCELLED_ERROR_CODE));
					return;
				}
				try {
					const parsed = fromFen(req.fen);
					if (!parsed.ok) {
						reject(new Error(parsed.error.message));
						return;
					}
					resolve(
						searchBestMove(parsed.value, {
							difficulty: req.difficulty,
							timeBudgetMs: req.timeBudgetMs,
							historyFens: req.historyFens,
							seed: req.seed,
							transpositionTable: this.tt,
						}),
					);
				} catch (err) {
					reject(
						err instanceof Error ? err : new Error("Direct search failed"),
					);
				}
			}, 0);
		});
	}

	cancelPending(): void {
		this.generation += 1;
	}

	dispose(): void {
		this.disposed = true;
		this.generation += 1;
		this.tt.clear();
	}
}

export interface WorkerBotEngineClientOptions {
	readonly createWorker?: () => WorkerLike;
	readonly hardTimeoutBufferMs?: number;
}

function defaultCreateWorker(): WorkerLike {
	return new Worker(new URL("./bot.worker.ts", import.meta.url), {
		type: "module",
	});
}

/**
 * Web Worker backed BotEngineClient with requestId correlation, hard-timeout
 * termination + respawn, explicit cancellation, and capped fallback to DirectBotEngineClient.
 */
export class WorkerBotEngineClient implements BotEngineClient {
	private worker: WorkerLike | null = null;
	private workerPermanentlyDisabled = false;
	private hasReceivedWorkerMessage = false;
	private nextRequestId = 1;
	private disposed = false;
	private readonly createWorkerFn: () => WorkerLike;
	private readonly hardTimeoutBufferMs: number;
	private readonly fallback = new DirectBotEngineClient();
	private readonly pendingSetup = new Map<
		number,
		PendingRequest<BotSetupSelection>
	>();
	private readonly pendingSearch = new Map<
		number,
		PendingRequest<BotSearchResult>
	>();

	constructor(options?: WorkerBotEngineClientOptions) {
		this.createWorkerFn = options?.createWorker ?? defaultCreateWorker;
		this.hardTimeoutBufferMs = options?.hardTimeoutBufferMs ?? 2500;
		this.ensureWorker();
	}

	private ensureWorker(): WorkerLike | null {
		if (this.disposed || this.workerPermanentlyDisabled) return null;
		if (this.worker) return this.worker;
		try {
			const worker = this.createWorkerFn();
			worker.addEventListener("message", this.handleMessage);
			worker.addEventListener("error", this.handleError);
			this.worker = worker;
			return worker;
		} catch {
			this.worker = null;
			this.workerPermanentlyDisabled = true;
			return null;
		}
	}

	private readonly handleMessage = (
		event: MessageEvent<BotWorkerResponse>,
	): void => {
		this.hasReceivedWorkerMessage = true;
		const data = event.data;
		if (data.type === "setup_result") {
			const entry = this.pendingSetup.get(data.requestId);
			if (!entry) return;
			clearTimeout(entry.timeoutId);
			this.pendingSetup.delete(data.requestId);
			entry.resolve(data.selection);
			return;
		}

		if (data.type === "move_result") {
			const entry = this.pendingSearch.get(data.requestId);
			if (!entry) return;
			clearTimeout(entry.timeoutId);
			this.pendingSearch.delete(data.requestId);
			entry.resolve(data.result);
			return;
		}

		if (data.type === "error") {
			const setupEntry = this.pendingSetup.get(data.requestId);
			if (setupEntry) {
				clearTimeout(setupEntry.timeoutId);
				this.pendingSetup.delete(data.requestId);
				setupEntry.reject(new Error(data.message));
				return;
			}
			const searchEntry = this.pendingSearch.get(data.requestId);
			if (searchEntry) {
				clearTimeout(searchEntry.timeoutId);
				this.pendingSearch.delete(data.requestId);
				searchEntry.reject(new Error(data.message));
			}
		}
	};

	private readonly handleError = (): void => {
		// If the worker errored before ever responding (e.g. strict CSP), don't loop-respawn
		if (!this.hasReceivedWorkerMessage) {
			this.workerPermanentlyDisabled = true;
		}
		this.resetWorker("BOT_WORKER_ERROR");
	};

	private resetWorker(reason: string): void {
		if (this.worker) {
			try {
				this.worker.terminate();
			} catch {
				// Ignore terminate errors
			}
			this.worker = null;
		}
		const err = new Error(reason);
		for (const entry of this.pendingSetup.values()) {
			clearTimeout(entry.timeoutId);
			entry.reject(err);
		}
		this.pendingSetup.clear();
		for (const entry of this.pendingSearch.values()) {
			clearTimeout(entry.timeoutId);
			entry.reject(err);
		}
		this.pendingSearch.clear();
	}

	/**
	 * Immediately terminates any busy worker search without triggering main-thread fallback.
	 */
	cancelPending(): void {
		this.fallback.cancelPending();
		if (this.pendingSearch.size > 0 || this.pendingSetup.size > 0) {
			this.resetWorker(CANCELLED_ERROR_CODE);
		}
	}

	async selectSetup(req: SelectSetupRequest): Promise<BotSetupSelection> {
		if (this.disposed) {
			throw new Error("BOT_CLIENT_DISPOSED");
		}
		const worker = this.ensureWorker();
		if (!worker) {
			return this.fallback.selectSetup(req);
		}

		const requestId = this.nextRequestId++;
		try {
			return await new Promise<BotSetupSelection>((resolve, reject) => {
				const timeoutId = setTimeout(() => {
					this.pendingSetup.delete(requestId);
					this.resetWorker("BOT_SETUP_TIMEOUT");
					reject(new Error("BOT_SETUP_TIMEOUT"));
				}, 3000);

				this.pendingSetup.set(requestId, { resolve, reject, timeoutId });
				worker.postMessage({
					type: "select_setup",
					requestId,
					side: req.side,
					difficulty: req.difficulty,
					seed: req.seed,
				});
			});
		} catch (err) {
			if (
				this.disposed ||
				(err instanceof Error && err.message === CANCELLED_ERROR_CODE)
			) {
				throw err;
			}
			return this.fallback.selectSetup(req);
		}
	}

	async searchMove(req: SearchMoveRequest): Promise<BotSearchResult> {
		if (this.disposed) {
			throw new Error("BOT_CLIENT_DISPOSED");
		}
		const worker = this.ensureWorker();
		if (!worker) {
			return this.fallback.searchMove(req);
		}

		const requestId = this.nextRequestId++;
		const hardTimeoutMs = Math.max(
			500,
			req.timeBudgetMs + this.hardTimeoutBufferMs,
		);

		try {
			return await new Promise<BotSearchResult>((resolve, reject) => {
				const timeoutId = setTimeout(() => {
					this.pendingSearch.delete(requestId);
					this.resetWorker("BOT_SEARCH_TIMEOUT");
					reject(new Error("BOT_SEARCH_TIMEOUT"));
				}, hardTimeoutMs);

				this.pendingSearch.set(requestId, { resolve, reject, timeoutId });
				worker.postMessage({
					type: "search_move",
					requestId,
					fen: req.fen,
					historyFens: req.historyFens,
					difficulty: req.difficulty,
					timeBudgetMs: req.timeBudgetMs,
					seed: req.seed,
				});
			});
		} catch (err) {
			if (
				this.disposed ||
				(err instanceof Error &&
					(err.message === CANCELLED_ERROR_CODE ||
						err.message === "NO_LEGAL_MOVES"))
			) {
				throw err;
			}
			// Respawn worker for next turn (unless permanently disabled) and complete
			// current turn via a fast, capped emergency fallback so main thread never freezes.
			this.ensureWorker();
			return this.fallback.searchMove({
				...req,
				timeBudgetMs: Math.min(req.timeBudgetMs, EMERGENCY_FALLBACK_BUDGET_MS),
			});
		}
	}

	dispose(): void {
		this.disposed = true;
		this.fallback.dispose();
		this.resetWorker("BOT_CLIENT_DISPOSED");
	}
}

/**
 * Factory creating a Web Worker client in browsers and automatically falling
 * back to DirectBotEngineClient when Worker is unavailable or throws on init.
 */
export function createBotEngineClient(): BotEngineClient {
	if (typeof Worker === "undefined") {
		return new DirectBotEngineClient();
	}
	try {
		return new WorkerBotEngineClient();
	} catch {
		return new DirectBotEngineClient();
	}
}
