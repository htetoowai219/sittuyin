import {
	BOT_DIFFICULTY_CONFIGS,
	type BotDifficulty,
	evaluatePosition,
	shouldAcceptDrawOffer,
} from "@sittuyin/ai";
import {
	applyMove,
	applySetupAction,
	createGame,
	type EngineError,
	type GameState,
	getLegalMoves,
	type Move,
	type OfficerRole,
	oppositeSide,
	type Result,
	type SetupAction,
	type SetupPlacements,
	type Side,
	type Square,
	toFen,
	toPlayerView,
} from "@sittuyin/engine";
import type { TimeControl } from "@sittuyin/shared";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type AppLocale, formatSideName, m } from "@/i18n/locale";
import { createBotEngineClient } from "../bot/bot-engine-client";
import type { BotEngineClient } from "../bot/bot-protocol";
import { applyRandomSetupToState } from "./local-match-adapter";
import {
	type ExtendedOutcome,
	type MatchAdapter,
	type MatchClockState,
	type MatchPlayerHud,
	TIME_CONTROL_CONFIGS,
} from "./types";

export interface BotMatchOptions {
	readonly difficulty: BotDifficulty;
	readonly humanSide: Side;
	readonly timeControl: TimeControl | null;
	readonly locale: AppLocale;
	readonly seed?: number;
	readonly clientFactory?: () => BotEngineClient;
	readonly minPacingMs?: number;
	readonly onDrawDeclined?: () => void;
	readonly onBotError?: (message: string) => void;
}

interface InternalBotMatch {
	readonly matchNonce: number;
	readonly gameState: GameState;
	readonly historyStates: readonly GameState[];
	readonly extraOutcome: ExtendedOutcome | null;
	readonly isBotThinking: boolean;
	readonly lastBotEvalCp: number | null;
}

function createInitialClock(
	timeControl: TimeControl | null,
): MatchClockState | null {
	if (timeControl === null) {
		return null;
	}
	const cfg = TIME_CONTROL_CONFIGS[timeControl];
	return {
		enabled: true,
		timeControl,
		remainingMs: {
			red: cfg.initialMs,
			black: cfg.initialMs,
		},
		activeSide: null,
		lowTimeThresholdMs: 30_000,
		criticalTimeThresholdMs: 10_000,
		syncedAtMs: Date.now(),
	};
}

function generateCryptoSeed(): number {
	if (
		typeof globalThis.crypto !== "undefined" &&
		typeof globalThis.crypto.getRandomValues === "function"
	) {
		const buf = new Uint32Array(1);
		globalThis.crypto.getRandomValues(buf);
		return buf[0] ?? 1;
	}
	return Date.now() >>> 0 || 1;
}

export function getBotDisplayName(
	difficulty: BotDifficulty,
	locale: AppLocale,
): string {
	switch (difficulty) {
		case "beginner":
			return m.bot_name_beginner({}, { locale });
		case "intermediate":
			return m.bot_name_intermediate({}, { locale });
		case "master":
			return m.bot_name_master({}, { locale });
	}
}

export function computeBotTimeBudgetMs(
	difficulty: BotDifficulty,
	clock: MatchClockState | null,
	botSide: Side,
): number {
	const baseBudgetMs = BOT_DIFFICULTY_CONFIGS[difficulty].baseTimeBudgetMs;
	if (!clock?.enabled || clock.timeControl === null) {
		return baseBudgetMs;
	}
	const botRemainingMs = clock.remainingMs[botSide];
	const incrementMs = TIME_CONTROL_CONFIGS[clock.timeControl].incrementMs;
	return Math.min(
		baseBudgetMs,
		Math.max(80, Math.floor(botRemainingMs * 0.06 + incrementMs * 0.5)),
	);
}

export function computeBotPacingDelayMs(
	elapsedMs: number,
	clock: MatchClockState | null,
	botSide: Side,
	minPacingMs = 350,
): number {
	if (minPacingMs <= 0) {
		return 0;
	}
	if (clock?.enabled && clock.remainingMs[botSide] < 15_000) {
		return 0;
	}
	return Math.max(0, minPacingMs - elapsedMs);
}

export function applyBotSetupPlacements(
	state: GameState,
	botSide: Side,
	placements: SetupPlacements,
): Result<GameState, EngineError> {
	if (state.phase !== "setup" || state.setupReady[botSide]) {
		return { ok: true, value: state };
	}
	const cleared = applySetupAction(state, botSide, { kind: "clear" });
	if (!cleared.ok) {
		return cleared;
	}
	let current = cleared.value;
	const entries = Object.entries(placements) as [
		Square,
		OfficerRole | undefined,
	][];
	for (const [sq, role] of entries) {
		if (!role) continue;
		const placed = applySetupAction(current, botSide, {
			kind: "place",
			role,
			to: sq,
		});
		if (!placed.ok) {
			return placed;
		}
		current = placed.value;
	}
	return applySetupAction(current, botSide, { kind: "lock" });
}

function createInitialInternal(matchNonce: number): InternalBotMatch {
	const gameState = createGame();
	return {
		matchNonce,
		gameState,
		historyStates: [gameState],
		extraOutcome: null,
		isBotThinking: false,
		lastBotEvalCp: null,
	};
}

export function useBotMatchAdapter(options: BotMatchOptions): {
	adapter: MatchAdapter;
	resetMatch: () => void;
} {
	const {
		difficulty,
		humanSide,
		timeControl,
		locale,
		seed,
		clientFactory,
		minPacingMs = 350,
		onDrawDeclined,
		onBotError,
	} = options;

	const botSide = oppositeSide(humanSide);

	const [internal, setInternal] = useState<InternalBotMatch>(() =>
		createInitialInternal(1),
	);
	const [clock, setClock] = useState<MatchClockState | null>(() =>
		createInitialClock(timeControl),
	);

	const internalRef = useRef(internal);
	internalRef.current = internal;

	const clockRef = useRef(clock);
	clockRef.current = clock;

	const activeRequestIdRef = useRef(0);
	const pacingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const inFlightPlyKeyRef = useRef<string | null>(null);
	const clientRef = useRef<BotEngineClient | null>(null);

	const onDrawDeclinedRef = useRef(onDrawDeclined);
	onDrawDeclinedRef.current = onDrawDeclined;

	const onBotErrorRef = useRef(onBotError);
	onBotErrorRef.current = onBotError;

	const getClient = useCallback((): BotEngineClient => {
		if (!clientRef.current) {
			clientRef.current = clientFactory
				? clientFactory()
				: createBotEngineClient();
		}
		return clientRef.current;
	}, [clientFactory]);

	const clearPendingPacing = useCallback(() => {
		if (pacingTimerRef.current !== null) {
			clearTimeout(pacingTimerRef.current);
			pacingTimerRef.current = null;
		}
	}, []);

	const cancelInFlight = useCallback(() => {
		activeRequestIdRef.current += 1;
		inFlightPlyKeyRef.current = null;
		clearPendingPacing();
		clientRef.current?.cancelPending();
	}, [clearPendingPacing]);

	// Dispose worker client on unmount
	useEffect(() => {
		return () => {
			cancelInFlight();
			if (clientRef.current) {
				clientRef.current.dispose();
				clientRef.current = null;
			}
		};
	}, [cancelInFlight]);

	const startFreshMatch = useCallback(() => {
		cancelInFlight();
		const nextNonce = internalRef.current.matchNonce + 1;
		const fresh = createInitialInternal(nextNonce);
		internalRef.current = fresh;
		setInternal(fresh);

		const freshClock = createInitialClock(timeControl);
		clockRef.current = freshClock;
		setClock(freshClock);
	}, [cancelInFlight, timeControl]);

	// Reset immediately whenever difficulty, humanSide, or timeControl changes
	const configKey = `${difficulty}:${humanSide}:${timeControl ?? "untimed"}`;
	const prevConfigKeyRef = useRef(configKey);
	useEffect(() => {
		if (prevConfigKeyRef.current !== configKey) {
			prevConfigKeyRef.current = configKey;
			startFreshMatch();
		}
	}, [configKey, startFreshMatch]);

	// Kick off hidden bot setup immediately whenever a new match starts in setup phase
	const matchNonce = internal.matchNonce;
	useEffect(() => {
		const current = internalRef.current;
		if (
			current.matchNonce !== matchNonce ||
			current.gameState.phase !== "setup" ||
			current.gameState.setupReady[botSide]
		) {
			return;
		}

		const requestId = ++activeRequestIdRef.current;
		const client = getClient();

		void client
			.selectSetup({
				side: botSide,
				difficulty,
				seed,
			})
			.then((selection) => {
				if (requestId !== activeRequestIdRef.current) {
					return;
				}
				const latest = internalRef.current;
				if (
					latest.gameState.phase !== "setup" ||
					latest.gameState.setupReady[botSide]
				) {
					return;
				}

				const applied = applyBotSetupPlacements(
					latest.gameState,
					botSide,
					selection.placements,
				);
				if (!applied.ok) {
					onBotErrorRef.current?.(applied.error.message);
					return;
				}

				const nextState = applied.value;
				const enteredPlaying = nextState.phase === "playing";
				const nextInternal: InternalBotMatch = {
					...latest,
					gameState: nextState,
					historyStates: enteredPlaying ? [nextState] : latest.historyStates,
				};
				internalRef.current = nextInternal;
				setInternal(nextInternal);

				if (enteredPlaying && clockRef.current?.enabled) {
					const startedClock: MatchClockState = {
						...clockRef.current,
						activeSide: nextState.turn,
						syncedAtMs: Date.now(),
					};
					clockRef.current = startedClock;
					setClock(startedClock);
				}
			})
			.catch((error: unknown) => {
				if (requestId !== activeRequestIdRef.current) {
					return;
				}
				onBotErrorRef.current?.(
					error instanceof Error ? error.message : "Bot setup failed",
				);
			});
	}, [matchNonce, botSide, difficulty, seed, getClient]);

	const activeOutcome: ExtendedOutcome | null =
		internal.extraOutcome ?? internal.gameState.outcome;

	// Tick timed clock during playing phase (for both human and bot turns)
	useEffect(() => {
		if (
			internal.gameState.phase !== "playing" ||
			activeOutcome !== null ||
			timeControl === null
		) {
			return;
		}

		const intervalId = setInterval(() => {
			const currentClock = clockRef.current;
			const currentInternal = internalRef.current;
			if (
				!currentClock?.enabled ||
				currentInternal.gameState.phase !== "playing" ||
				currentInternal.extraOutcome !== null ||
				currentInternal.gameState.outcome !== null
			) {
				return;
			}

			const activeSide = currentInternal.gameState.turn;
			const now = Date.now();
			const elapsed = Math.max(0, now - currentClock.syncedAtMs);
			const nextRemaining = Math.max(
				0,
				currentClock.remainingMs[activeSide] - elapsed,
			);

			const updatedClock: MatchClockState = {
				...currentClock,
				activeSide: nextRemaining === 0 ? null : activeSide,
				remainingMs: {
					...currentClock.remainingMs,
					[activeSide]: nextRemaining,
				},
				syncedAtMs: now,
			};
			clockRef.current = updatedClock;
			setClock(updatedClock);

			if (nextRemaining === 0) {
				cancelInFlight();
				const timedOut: InternalBotMatch = {
					...currentInternal,
					isBotThinking: false,
					extraOutcome: {
						status: "win",
						winner: oppositeSide(activeSide),
						reason: "timeout",
					},
				};
				internalRef.current = timedOut;
				setInternal(timedOut);
			}
		}, 100);

		return () => clearInterval(intervalId);
	}, [internal.gameState.phase, activeOutcome, timeControl, cancelInFlight]);

	// Trigger bot search whenever it is the bot's turn in playing phase
	const currentPhase = internal.gameState.phase;
	const currentTurn = internal.gameState.turn;
	const moveCount = internal.gameState.moveHistory.length;
	useEffect(() => {
		if (
			currentPhase !== "playing" ||
			activeOutcome !== null ||
			currentTurn !== botSide
		) {
			return;
		}
		const current = internalRef.current;
		if (current.matchNonce !== matchNonce) {
			return;
		}

		const plyKey = `${matchNonce}:${moveCount}`;
		if (inFlightPlyKeyRef.current === plyKey) {
			return;
		}
		inFlightPlyKeyRef.current = plyKey;

		const requestId = ++activeRequestIdRef.current;
		const searchState = current.gameState;
		const historyFens = current.historyStates.slice(0, -1).map(toFen);
		const effectiveBudgetMs = computeBotTimeBudgetMs(
			difficulty,
			clockRef.current,
			botSide,
		);

		const thinkingInternal: InternalBotMatch = {
			...current,
			isBotThinking: true,
		};
		internalRef.current = thinkingInternal;
		setInternal(thinkingInternal);

		const client = getClient();
		const turnStartedAt = Date.now();

		void client
			.searchMove({
				fen: toFen(searchState),
				historyFens,
				difficulty,
				timeBudgetMs: effectiveBudgetMs,
				seed,
			})
			.then((result) => {
				if (requestId !== activeRequestIdRef.current) {
					return;
				}

				const commitBotMove = () => {
					if (requestId !== activeRequestIdRef.current) {
						return;
					}
					const latest = internalRef.current;
					if (
						latest.gameState.phase !== "playing" ||
						latest.extraOutcome !== null ||
						latest.gameState.outcome !== null ||
						latest.gameState.turn !== botSide
					) {
						return;
					}

					const now = Date.now();
					// Check for flag BEFORE committing bot's move
					if (clockRef.current?.enabled && clockRef.current.timeControl) {
						const elapsed = Math.max(0, now - clockRef.current.syncedAtMs);
						const afterMoveMs = Math.max(
							0,
							clockRef.current.remainingMs[botSide] - elapsed,
						);
						if (afterMoveMs === 0) {
							inFlightPlyKeyRef.current = null;
							const flaggedClock: MatchClockState = {
								...clockRef.current,
								activeSide: null,
								remainingMs: {
									...clockRef.current.remainingMs,
									[botSide]: 0,
								},
								syncedAtMs: now,
							};
							clockRef.current = flaggedClock;
							setClock(flaggedClock);

							const timedOut: InternalBotMatch = {
								...latest,
								isBotThinking: false,
								extraOutcome: {
									status: "win",
									winner: humanSide,
									reason: "timeout",
								},
							};
							internalRef.current = timedOut;
							setInternal(timedOut);
							return;
						}
					}

					// Validate every move through @sittuyin/engine
					let applied = applyMove(latest.gameState, result.move);
					if (!applied.ok) {
						const fallbackMove = getLegalMoves(latest.gameState)[0];
						if (!fallbackMove) {
							inFlightPlyKeyRef.current = null;
							const recovered: InternalBotMatch = {
								...latest,
								isBotThinking: false,
							};
							internalRef.current = recovered;
							setInternal(recovered);
							return;
						}
						applied = applyMove(latest.gameState, fallbackMove);
						if (!applied.ok) {
							inFlightPlyKeyRef.current = null;
							const recovered: InternalBotMatch = {
								...latest,
								isBotThinking: false,
							};
							internalRef.current = recovered;
							setInternal(recovered);
							return;
						}
					}

					const nextState = applied.value;

					if (clockRef.current?.enabled && clockRef.current.timeControl) {
						const cfg = TIME_CONTROL_CONFIGS[clockRef.current.timeControl];
						const elapsed = Math.max(0, now - clockRef.current.syncedAtMs);
						const afterMoveMs = Math.max(
							0,
							clockRef.current.remainingMs[botSide] - elapsed,
						);
						const finalMs = afterMoveMs + cfg.incrementMs;
						const nextClock: MatchClockState = {
							...clockRef.current,
							activeSide: nextState.phase === "playing" ? nextState.turn : null,
							remainingMs: {
								...clockRef.current.remainingMs,
								[botSide]: finalMs,
							},
							syncedAtMs: now,
						};
						clockRef.current = nextClock;
						setClock(nextClock);
					}

					inFlightPlyKeyRef.current = null;
					const committed: InternalBotMatch = {
						...latest,
						gameState: nextState,
						historyStates: [...latest.historyStates, nextState],
						isBotThinking: false,
						lastBotEvalCp: result.scoreCp,
					};
					internalRef.current = committed;
					setInternal(committed);
				};

				const elapsed = Date.now() - turnStartedAt;
				const pacingDelayMs = computeBotPacingDelayMs(
					elapsed,
					clockRef.current,
					botSide,
					minPacingMs,
				);

				if (pacingDelayMs > 0) {
					clearPendingPacing();
					pacingTimerRef.current = setTimeout(() => {
						pacingTimerRef.current = null;
						commitBotMove();
					}, pacingDelayMs);
				} else {
					commitBotMove();
				}
			})
			.catch((error: unknown) => {
				if (requestId !== activeRequestIdRef.current) {
					return;
				}
				inFlightPlyKeyRef.current = null;
				const latest = internalRef.current;
				const recovered: InternalBotMatch = {
					...latest,
					isBotThinking: false,
				};
				internalRef.current = recovered;
				setInternal(recovered);
				onBotErrorRef.current?.(
					error instanceof Error ? error.message : "Bot search failed",
				);
			});
	}, [
		matchNonce,
		currentPhase,
		currentTurn,
		moveCount,
		activeOutcome,
		botSide,
		humanSide,
		difficulty,
		seed,
		minPacingMs,
		getClient,
		clearPendingPacing,
	]);

	const dispatchSetup = useCallback(
		(action: SetupAction): Result<void, EngineError> => {
			const current = internalRef.current;
			if (
				current.extraOutcome !== null ||
				current.gameState.outcome !== null ||
				current.gameState.phase !== "setup" ||
				(current.gameState.setupReady[humanSide] && action.kind !== "unlock")
			) {
				return {
					ok: false,
					error: {
						code: "INVALID_PHASE",
						message: "Setup is no longer active for your side.",
					},
				};
			}

			const result = applySetupAction(current.gameState, humanSide, action);
			if (!result.ok) {
				return result;
			}

			const nextState = result.value;
			const enteredPlaying = nextState.phase === "playing";
			const nextInternal: InternalBotMatch = {
				...current,
				gameState: nextState,
				historyStates: enteredPlaying ? [nextState] : current.historyStates,
			};
			internalRef.current = nextInternal;
			setInternal(nextInternal);

			if (enteredPlaying && clockRef.current?.enabled) {
				const startedClock: MatchClockState = {
					...clockRef.current,
					activeSide: nextState.turn,
					syncedAtMs: Date.now(),
				};
				clockRef.current = startedClock;
				setClock(startedClock);
			}

			return { ok: true, value: undefined };
		},
		[humanSide],
	);

	const applyRandomSetup = useCallback((): Result<void, EngineError> => {
		const current = internalRef.current;
		if (
			current.extraOutcome !== null ||
			current.gameState.outcome !== null ||
			current.gameState.phase !== "setup" ||
			current.gameState.setupReady[humanSide]
		) {
			return {
				ok: false,
				error: {
					code: "INVALID_PHASE",
					message: "Setup is no longer active for your side.",
				},
			};
		}

		const result = applyRandomSetupToState(
			current.gameState,
			humanSide,
			generateCryptoSeed(),
		);
		if (!result.ok) {
			return result;
		}

		const nextInternal: InternalBotMatch = {
			...current,
			gameState: result.value,
		};
		internalRef.current = nextInternal;
		setInternal(nextInternal);
		return { ok: true, value: undefined };
	}, [humanSide]);

	const dispatchMove = useCallback(
		(move: Move): Result<void, EngineError> => {
			const current = internalRef.current;
			if (
				current.extraOutcome !== null ||
				current.gameState.outcome !== null ||
				current.gameState.phase !== "playing"
			) {
				return {
					ok: false,
					error: {
						code: "INVALID_PHASE",
						message: "The match has already ended.",
					},
				};
			}
			if (current.gameState.turn !== humanSide || current.isBotThinking) {
				return {
					ok: false,
					error: {
						code: "WRONG_TURN",
						message: "Wait for Sittuyin Bot to finish thinking.",
					},
				};
			}

			const now = Date.now();
			// Check for flag BEFORE committing human's move
			if (clockRef.current?.enabled && clockRef.current.timeControl) {
				const elapsed = Math.max(0, now - clockRef.current.syncedAtMs);
				const remaining = Math.max(
					0,
					clockRef.current.remainingMs[humanSide] - elapsed,
				);
				if (remaining === 0) {
					const flaggedClock: MatchClockState = {
						...clockRef.current,
						activeSide: null,
						remainingMs: {
							...clockRef.current.remainingMs,
							[humanSide]: 0,
						},
						syncedAtMs: now,
					};
					clockRef.current = flaggedClock;
					setClock(flaggedClock);

					const timedOut: InternalBotMatch = {
						...current,
						isBotThinking: false,
						extraOutcome: {
							status: "win",
							winner: botSide,
							reason: "timeout",
						},
					};
					internalRef.current = timedOut;
					setInternal(timedOut);
					return {
						ok: false,
						error: {
							code: "INVALID_PHASE",
							message: "Your clock reached zero.",
						},
					};
				}
			}

			const result = applyMove(current.gameState, move);
			if (!result.ok) {
				return result;
			}

			const nextState = result.value;

			if (clockRef.current?.enabled && clockRef.current.timeControl) {
				const cfg = TIME_CONTROL_CONFIGS[clockRef.current.timeControl];
				const elapsed = Math.max(0, now - clockRef.current.syncedAtMs);
				const remaining = Math.max(
					0,
					clockRef.current.remainingMs[humanSide] - elapsed,
				);
				const afterInc = remaining + cfg.incrementMs;
				const nextClock: MatchClockState = {
					...clockRef.current,
					activeSide: nextState.phase === "playing" ? nextState.turn : null,
					remainingMs: {
						...clockRef.current.remainingMs,
						[humanSide]: afterInc,
					},
					syncedAtMs: now,
				};
				clockRef.current = nextClock;
				setClock(nextClock);
			}

			const nextInternal: InternalBotMatch = {
				...current,
				gameState: nextState,
				historyStates: [...current.historyStates, nextState],
				lastBotEvalCp: null,
			};
			internalRef.current = nextInternal;
			setInternal(nextInternal);

			return { ok: true, value: undefined };
		},
		[humanSide, botSide],
	);

	const requestResign = useCallback(() => {
		const current = internalRef.current;
		if (current.extraOutcome !== null || current.gameState.outcome !== null) {
			return;
		}
		cancelInFlight();
		const resigned: InternalBotMatch = {
			...current,
			isBotThinking: false,
			extraOutcome: {
				status: "win",
				winner: botSide,
				reason: "resignation",
			},
		};
		internalRef.current = resigned;
		setInternal(resigned);

		if (clockRef.current?.enabled) {
			const stoppedClock: MatchClockState = {
				...clockRef.current,
				activeSide: null,
			};
			clockRef.current = stoppedClock;
			setClock(stoppedClock);
		}
	}, [botSide, cancelInFlight]);

	const requestDraw = useCallback(() => {
		const current = internalRef.current;
		if (
			current.extraOutcome !== null ||
			current.gameState.outcome !== null ||
			current.gameState.phase !== "playing" ||
			current.isBotThinking
		) {
			return;
		}

		// Use cached bot search eval when available; otherwise fall back to fast
		// deterministic static eval so Offer Draw never blocks the main UI thread.
		const evalCpForDecision =
			current.lastBotEvalCp !== null
				? current.lastBotEvalCp
				: current.gameState.turn === botSide
					? evaluatePosition(current.gameState)
					: -evaluatePosition(current.gameState);

		const decision = shouldAcceptDrawOffer(current.gameState, {
			botSide,
			difficulty,
			lastBotEvalCp: evalCpForDecision,
		});

		if (decision.accept) {
			cancelInFlight();
			const drawn: InternalBotMatch = {
				...current,
				isBotThinking: false,
				extraOutcome: {
					status: "draw",
					winner: null,
					reason: "agreed",
				},
			};
			internalRef.current = drawn;
			setInternal(drawn);

			if (clockRef.current?.enabled) {
				const stoppedClock: MatchClockState = {
					...clockRef.current,
					activeSide: null,
				};
				clockRef.current = stoppedClock;
				setClock(stoppedClock);
			}
			return;
		}

		onDrawDeclinedRef.current?.();
	}, [botSide, difficulty, cancelInFlight]);

	const confirmHandoff = useCallback(() => {
		// No pass-and-play handoff curtain in bot matches
	}, []);

	const view = useMemo(
		() => toPlayerView(internal.gameState, humanSide),
		[internal.gameState, humanSide],
	);

	const players = useMemo<Readonly<Record<Side, MatchPlayerHud>>>(() => {
		const botName = getBotDisplayName(difficulty, locale);
		const humanHud: MatchPlayerHud = {
			side: humanSide,
			displayName: formatSideName(humanSide, locale),
			rating: null,
			connected: true,
			isLocal: true,
		};
		const botHud: MatchPlayerHud = {
			side: botSide,
			displayName: botName,
			rating: null,
			connected: true,
			isLocal: false,
		};
		return humanSide === "red"
			? { red: humanHud, black: botHud }
			: { red: botHud, black: humanHud };
	}, [difficulty, locale, humanSide, botSide]);

	const isInteractive = useMemo(() => {
		if (activeOutcome !== null) {
			return false;
		}
		if (internal.gameState.phase === "setup") {
			return !internal.gameState.setupReady[humanSide];
		}
		if (internal.gameState.phase === "playing") {
			return internal.gameState.turn === humanSide && !internal.isBotThinking;
		}
		return false;
	}, [
		activeOutcome,
		internal.gameState.phase,
		internal.gameState.setupReady,
		internal.gameState.turn,
		internal.isBotThinking,
		humanSide,
	]);

	const adapter = useMemo<MatchAdapter>(
		() => ({
			mode: "local_bot",
			view,
			players,
			clock,
			historyStates: internal.historyStates,
			pendingRevealHandoff: null,
			connectionStatus: "local",
			isInteractive,
			isOpponentThinking: internal.isBotThinking,
			outcome: activeOutcome,
			dispatchSetup,
			dispatchMove,
			applyRandomSetup,
			requestResign,
			requestDraw,
			confirmHandoff,
		}),
		[
			view,
			players,
			clock,
			internal.historyStates,
			internal.isBotThinking,
			isInteractive,
			activeOutcome,
			dispatchSetup,
			dispatchMove,
			applyRandomSetup,
			requestResign,
			requestDraw,
			confirmHandoff,
		],
	);

	return { adapter, resetMatch: startFreshMatch };
}
