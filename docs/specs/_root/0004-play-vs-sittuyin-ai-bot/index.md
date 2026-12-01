# 0004. Play vs Sittuyin AI bot with Web Worker engine and BotMatchAdapter

**Date**: 2026-12-01
**Status**: Accepted

## Summary

This spec adds a client side Play vs Bot mode under `/$locale/play` powered by a new pure TypeScript AI package (`packages/sittuyin-ai`) running inside a browser Web Worker (a background browser thread so search never freezes the board). Players can choose Beginner, Intermediate, or Master difficulty, pick Red, Black, or Random side, and play timed or untimed Sittuyin games with full simultaneous hidden setup, draw offer evaluation, rematch, and side swapping in both `/my` and `/en`. Building directly on `@sittuyin/engine` guarantees 100% rule accuracy, instant browser load, and zero server cost, while hiding the search behind a clean `BotEngineClient` interface leaves room to plug in a WebAssembly engine later.

## Requirements

**User stories**:
- As a solo Sittuyin player, I want to play a full game against an AI bot directly under `/$locale/play` with Beginner, Intermediate, or Master difficulty so that I can practice openings and tactics offline without waiting for an online opponent.
- As a player who prefers Myanmar or English, I want the bot setup controls, bot identity, thinking status, and match actions to be localized in `/my` and `/en` so that the experience feels native in either language.
- As a timed Sittuyin player, I want optional clocks to tick for both me and the bot so that I can practice time management against an opponent that speeds up when low on time.

**Acceptance criteria**:
- **AC-1**: `/$locale/play` adds a third mode tab (`vs_bot`) alongside Pass and Play and Sandbox, keeping Pass and Play as the default when no `mode` query param is provided, and parses URL search params `?mode=vs_bot&difficulty=beginner|intermediate|master&side=red|black|random&tc=untimed|rapid_10_5|rapid_15_10|classical_30_0`.
- **AC-2**: Selecting Play vs Bot shows a compact inline setup panel inside the `/$locale/play` toolbar with difficulty (`beginner`, `intermediate`, `master`), player side (`red`, `black`, `random`), and time control selectors, fully localized in `/my` and `/en`.
- **AC-3**: When a bot match starts, the bot selects and locks its hidden setup formation immediately in the background while staying hidden behind `toPlayerView` until the human confirms their own setup: Beginner uses valid random setups (`generateRandomSetup`), Intermediate selects from the 5 traditional `OPENING_PRESETS`, and Master selects from curated strong presets plus slight valid randomized officer variations.
- **AC-4**: Once both setups are locked, the game transitions to `playing`; if the human plays Black, the bot (Red) immediately searches and plays the first move, and on every bot turn the board input locks while a localized thinking indicator appears in the bot `PlayerHudBar`.
- **AC-5**: The AI engine in `packages/sittuyin-ai` (`@sittuyin/ai`) runs iterative deepening negamax with alpha beta pruning, quiescence search (extra capture and promotion search past the depth limit), Zobrist transposition table (a bounded hash cache of evaluated positions), MVV LVA plus killer move ordering, and Sittuyin aware evaluation (material, Sit ke myin promotion readiness, piece square tables, king safety, and mobility), scaled across Beginner, Intermediate, and Master with a 350ms minimum response pacing floor in the adapter.
- **AC-6**: All AI search runs off the main UI thread inside a native Vite module Web Worker using a typed `requestId` protocol, with automatic fallback to an async `DirectBotEngineClient` when `Worker` is unavailable or fails to initialize, and every returned move is validated against `@sittuyin/engine` before applying.
- **AC-7**: Changing difficulty, side, or time control, clicking New Match, switching modes, or unmounting `/$locale/play` cancels any in flight search by advancing `requestId` (and terminating the worker on unmount or hard timeout) so stale bot moves are never applied to a new match.
- **AC-8**: During a bot match, the human can resign (ending the match as a bot win by `resignation`), offer a draw (the bot accepts when its evaluation is losing or dead drawn and declines with a localized toast otherwise), and after game over trigger Rematch (same settings) or Swap Sides (flipping Red and Black).
- **AC-9**: When a time control is enabled, both clocks tick during active turns, the bot scales its per move search budget from its remaining clock, and if the bot clock reaches zero the human wins by `timeout`.
- **AC-10**: Bot matches remain ephemeral in memory (no database writes or localStorage persistence), and the bot `PlayerHudBar` displays a localized name with difficulty label (for example `Sittuyin Bot · Intermediate` / `စစ်တုရင်ဘော့ · အလယ်အလတ်`) and `rating: null`.

## Decision

**Chosen option**: Option 1: Pure TypeScript `@sittuyin/ai` workspace package running in a native Vite module Web Worker behind `BotEngineClient` and `BotMatchAdapter`.

Build a dedicated pure TypeScript AI package `packages/sittuyin-ai` depending only on `@sittuyin/engine`, execute it from `apps/web` inside a native Vite module Web Worker with a `DirectBotEngineClient` fallback, and wire it into `SittuyinMatchWorkspace` via a new `useBotMatchAdapter` hook under `/$locale/play`.

**Implementation skills**: `vitest` (`vitest-dev/vitest`, `.agents/skills/vitest/`) · `shadcn` (`shadcn/ui`, `.agents/skills/shadcn/`) · `tailwind-4-docs` (`tailwindlabs/tailwindcss`, `.agents/skills/tailwind-4-docs/`) · `tanstack-start-best-practices` (`tanstack/router`, `.agents/skills/tanstack-start-best-practices/`) · `turborepo` (`vercel/turborepo`, `.agents/skills/turborepo/`)

## Rationale

Reasoning, engine landscape analysis (including Fairy Stockfish WASM tradeoffs), and options considered: see [rationale.md](rationale.md).

## Feature design

**Data model sketch** (client in memory state and Web Worker protocol; no database tables):

| Entity | Key fields | Owner / Lifetime |
|---|---|---|
| `BotDifficulty` | `"beginner" \| "intermediate" \| "master"` | Shared type exported from `@sittuyin/ai` |
| `BotSideChoice` | `"red" \| "black" \| "random"` | `PlayPage` setup UI state; resolved to concrete `humanSide: Side` on match start |
| `BotMatchConfig` | `difficulty: BotDifficulty`, `humanSide: Side`, `timeControl: TimeControl \| null`, `seed?: number` | Immutable per match instance in `useBotMatchAdapter` |
| `BotSetupSelection` | `placements: SetupPlacements`, `strategy: "random" \| "preset" \| "master_variation"`, `presetId: OpeningPresetId \| null` | Returned by `selectBotSetup` in `@sittuyin/ai` |
| `BotSearchResult` | `move: Move`, `uci: string`, `scoreCp: number` (bot perspective centipawns), `depth: number`, `nodes: number`, `elapsedMs: number`, `timedOut: boolean` | Returned by `searchBestMove` in `@sittuyin/ai` |
| `BotWorkerRequest` | `select_setup { requestId, side, difficulty, seed? }` \| `search_move { requestId, fen, historyFens, difficulty, timeBudgetMs, seed? }` | Sent from `WorkerBotEngineClient` to `bot.worker.ts` |
| `BotWorkerResponse` | `setup_result { requestId, selection }` \| `move_result { requestId, result }` \| `error { requestId, message }` | Sent from `bot.worker.ts` to `WorkerBotEngineClient` |
| `BotAdapterRuntimeState` | `gameState: GameState`, `historyStates: readonly GameState[]`, `humanSide: Side`, `clock: MatchClockState \| null`, `extraOutcome: ExtendedOutcome \| null`, `isBotThinking: boolean`, `lastBotEvalCp: number \| null`, `activeRequestId: number` | Ephemeral React state in `useBotMatchAdapter` |

**State transitions**:
- Match lifecycle: `initializing_bot_setup` → `human_setup` (bot hidden setup already locked in `GameState`, masked by `toPlayerView(gameState, humanSide)`) → `playing_human_turn` ↔ `playing_bot_thinking` (worker search running + 350ms pacing floor) → `game_over` (engine outcome, `resignation`, `agreed` draw, or `timeout`) → `initializing_bot_setup` (on Rematch, Swap Sides, or config change).
- Cancellation rule: any transition to `game_over` or `initializing_bot_setup` increments `activeRequestId`; any arriving worker response whose `requestId !== activeRequestId` is silently discarded.

**API and interface surface**:

| Surface | Signature / Path | Key inputs | Key outputs | Auth / Scope | Key errors |
|---|---|---|---|---|---|
| `@sittuyin/ai` setup selector | `selectBotSetup(params)` | `side: Side`, `difficulty: BotDifficulty`, `seed?: number` | `BotSetupSelection` (guaranteed valid for `@sittuyin/engine`) | Pure TS, client only | None (deterministic fallback to `generateRandomSetup` if variation invalid) |
| `@sittuyin/ai` move search | `searchBestMove(state, options)` | `state: GameState`, `difficulty`, `timeBudgetMs`, `historyFens?: string[]`, `seed?: number` | `BotSearchResult` | Pure TS, client only | Throws `NO_LEGAL_MOVES` if called on terminal position |
| `@sittuyin/ai` draw evaluator | `shouldAcceptDrawOffer(state, options)` | `state: GameState`, `botSide: Side`, `difficulty`, `lastBotEvalCp: number \| null` | `{ accept: boolean, evalCp: number }` | Pure TS, client only | None |
| `BotEngineClient` (adapter boundary) | `selectSetup(req)` / `searchMove(req)` / `dispose()` | Typed worker request payloads | `Promise<BotSetupSelection>` / `Promise<BotSearchResult>` | Browser Web Worker (`WorkerBotEngineClient`) or async fallback (`DirectBotEngineClient`) | Worker crash or hard timeout (`timeBudgetMs + 2500ms`) triggers terminate, respawn, and single retry or legal move fallback |
| `MatchAdapter` extension | `apps/web/src/lib/adapters/types.ts` | Adds `"local_bot"` to `MatchAdapterMode`; optional `isOpponentThinking?: boolean` on `MatchAdapter`; optional `onSwapSidesRematch?: () => void` prop on `SittuyinMatchWorkspace` | Consumed by `SittuyinMatchWorkspace` and `PlayerHudBar` | Client UI only | Engine errors surfaced via existing `Result<void, EngineError>` toast path |
| `/$locale/play` route | `/$locale/play?mode=vs_bot&difficulty=...&side=...&tc=...` | `mode`, `difficulty`, `side`, `tc` search params | Renders `SittuyinMatchWorkspace` with `useBotMatchAdapter` when `mode === "vs_bot"` | Public route | Invalid query params silently fall back to defaults (`pass_and_play`, `intermediate`, `red`, `untimed`) |

**Difficulty and search tuning specification**:

| Difficulty | Hidden setup strategy | Search depth and budget | Evaluation and randomness |
|---|---|---|---|
| `beginner` | `generateRandomSetup(side, seed)` | Depth 1 to 2, base budget 150ms, quiescence off (captures scored statically) | Picks from top 3 legal moves via temperature weighted softmax (within 180cp of best) so blunders feel human without hanging mate in 1 every turn |
| `intermediate` | Uniform random pick from the 5 `OPENING_PRESETS` | Iterative deepening depth 3 to 4, base budget 600ms, quiescence on (depth cap 4), TT enabled | Picks from top 2 moves when within 35cp of best (light opening variety), deterministic on clear tactical wins |
| `master` | Curated pool of strong presets (`sin_cha`, `khan_tat`, `sit_ke_cha`, `yahhta_cha`) plus valid 1 swap officer variations on the back ranks | Iterative deepening up to depth 6, base budget 2000ms, full quiescence (depth cap 6), 65,536 entry Zobrist TT, MVV LVA + killer moves | Deterministic best move; full Sittuyin evaluation (material: Pawn 100, Elephant 320, General 340, Knight 360, Rook 520; Sit ke myin promotion proximity bonus; king shelter; rook open files; repetition avoidance via `historyFens`) |

**Timed clock budget scaling**:
- When `clock` is enabled, `effectiveBudgetMs = Math.min(baseBudgetMs, Math.max(80, Math.floor(botRemainingMs * 0.06 + incrementMs * 0.5)))`.
- Minimum UI pacing delay: `pacingDelayMs = clock && botRemainingMs < 15_000 ? 0 : Math.max(0, 350 - result.elapsedMs)` so the bot never wastes time under critical clock pressure while avoiding jarring instant moves at normal clock levels.

**Value sourcing**:

| Action | Value produced / displayed | Source |
|---|---|---|
| Open `/$locale/play?mode=vs_bot...` | Initial mode, difficulty, side choice, time control | Validated route search params in `apps/web/src/routes/$locale/play.tsx` with defaults (`pass_and_play`, `intermediate`, `red`, `untimed`) |
| Start bot match | Concrete `humanSide` and `botSide` | Resolved from `BotSideChoice` (`"red"` or `"black"` directly; `"random"` via `Math.random() < 0.5 ? "red" : "black"` or injected test seed) |
| Bot hidden setup lock | 8 officer placements on bot home ranks | `BotEngineClient.selectSetup` using `OPENING_PRESETS` and `generateRandomSetup` from `@sittuyin/engine` |
| Render opponent HUD | Bot display name and difficulty label, `rating: null` | Paraglide localized strings (`bot_name_beginner`, `bot_name_intermediate`, `bot_name_master`) selected by `activeLocale` and `difficulty` |
| Render thinking indicator | Pulsing localized "Thinking..." badge on bot HUD | `adapter.isOpponentThinking` boolean from `useBotMatchAdapter` |
| Bot move selection | Chosen legal `Move` and `scoreCp` | `BotEngineClient.searchMove` given current `toFen(gameState)`, `historyFens` (derived from `historyStates.map(toFen)`), `difficulty`, and `effectiveBudgetMs` |
| Human draw offer | Accept or decline outcome | `shouldAcceptDrawOffer` using `lastBotEvalCp` (or fresh 150ms eval if null): accepts when `botEvalCp <= -50` (bot is worse) or `Math.abs(botEvalCp) <= 25` after ply 20 (dead drawn), declines otherwise |
| Swap Sides rematch | Next match `humanSide` | `oppositeSide(currentHumanSide)` inside `PlayPage` / `useBotMatchAdapter` |

**Key invariants**:
- Every setup placement and play move produced by `@sittuyin/ai` MUST pass through `@sittuyin/engine` (`applySetupAction` and `applyMove`) in `useBotMatchAdapter`; the adapter never mutates `GameState` directly.
- While in `setup` phase, `toPlayerView(gameState, humanSide)` masks all bot officer placements until the human confirms setup.
- At most one search request is active at any time per adapter instance; stale worker messages (`requestId !== activeRequestId`) are always ignored.
- Transposition table memory is strictly bounded (max 65,536 entries, power of two mask replacement) and cleared on new match.
- On terminal positions or when `extraOutcome !== null`, the adapter never dispatches a new bot search and stops the clock immediately.

**Security model**:
- Public client side feature with zero authentication requirement, zero server calls, and zero PII or persistent storage.
- Worker code bundles only pure TypeScript logic from `@sittuyin/ai` and `@sittuyin/engine` with no network access, no dynamic code evaluation (`eval`), and bounded CPU/memory limits (hard timeout terminates and respawns the worker).

**Critical test scenarios**:
- Happy path setup and play: Human selects Play vs Bot (`intermediate`, `black`), confirms setup, bot (Red) immediately plays a legal opening move via `BotEngineClient`, human replies, and bot responds with board locked while thinking, verifies **AC-1**, **AC-2**, **AC-3**, **AC-4**, **AC-6**.
- Hidden setup confidentiality: During `setup` phase, `adapter.view.board` hides all bot officers even though the bot has already locked its formation in internal state, verifies **AC-3**.
- Difficulty differentiation and engine soundness: Unit tests in `packages/sittuyin-ai` confirm Beginner uses random setups, Intermediate picks from `OPENING_PRESETS`, Master finds forced tactical wins/mates in 2 and evaluates Sit ke myin promotion threats, and never returns an illegal move across seeded positions, verifies **AC-3**, **AC-5**.
- Stale request cancellation and fallback: Switching difficulty or clicking New Match mid search drops the late response from the old `requestId`; when `Worker` throws on init, `DirectBotEngineClient` seamlessly runs search and completes the turn, verifies **AC-6**, **AC-7**.
- Draw offer, resign, and rematch with swap sides: Resigning awards win to bot; draw offer is accepted when bot is losing (`eval <= -50cp`) and declined with toast when bot is winning; Swap Sides flips `humanSide` for the next match, verifies **AC-8**.
- Timed match clock and timeout: With `rapid_10_5`, bot clock ticks while thinking, budget scales down when bot has low time, and bot clock reaching zero ends the match as human win by `timeout`, verifies **AC-9**.
- Bilingual HUD and ephemeral state: Switching between `/my` and `/en` renders localized bot setup controls, thinking indicator, and bot HUD name with `rating: null`, and remounting starts a fresh match, verifies **AC-2**, **AC-10**.

## Build plan

*Build approach assumption*: No project wide build approach is recorded in `AGENTS.md`, so this plan uses **Tracer Bullet** vertical slices: first stand up a thin working end to end thread (package scaffold, basic legal search, worker client, `BotMatchAdapter`, and `/$locale/play` wiring), then thicken the AI engine strength, timed clocks, draw/rematch controls, and full bilingual polish.

1. Scaffold workspace package `packages/sittuyin-ai` (`@sittuyin/ai`) with `package.json`, `tsconfig.json`, Vitest config, and shared types (`BotDifficulty`, `BotSetupSelection`, `BotSearchResult`), wired into `pnpm-workspace.yaml` and `apps/web/package.json`, satisfies **AC-5**.
2. Implement `selectBotSetup` in `packages/sittuyin-ai` (Beginner random, Intermediate `OPENING_PRESETS`, Master curated presets plus valid officer variations) with unit tests verifying every generated setup passes `@sittuyin/engine` validation, satisfies **AC-3**.
3. Implement the core search engine in `packages/sittuyin-ai`: Sittuyin evaluation function (material, piece square tables, Sit ke myin promotion proximity, king safety, mobility), Zobrist hashing and bounded transposition table, MVV LVA plus killer move ordering, quiescence search, iterative deepening alpha beta negamax, difficulty tuning, and `shouldAcceptDrawOffer`, with tactical and legality unit tests, satisfies **AC-5**, **AC-8**.
4. Implement the Web Worker protocol and `BotEngineClient` in `apps/web/src/lib/bot/` (`bot-protocol.ts`, `bot.worker.ts`, `bot-engine-client.ts`) with native Vite module worker, `requestId` tracking, hard timeout termination/respawn, and automatic `DirectBotEngineClient` fallback, plus unit tests, satisfies **AC-6**, **AC-7**.
5. Extend `MatchAdapter` types (`local_bot` mode, optional `isOpponentThinking`) and implement `useBotMatchAdapter` in `apps/web/src/lib/adapters/bot-match-adapter.ts` handling immediate hidden bot setup, turn orchestration, 350ms pacing floor, timed clock ticking and budget scaling, resign, evaluation based draw offer response, and cancellation on reset/unmount, with adapter unit tests, satisfies **AC-3**, **AC-4**, **AC-6**, **AC-7**, **AC-8**, **AC-9**, **AC-10**.
6. Update `PlayerHudBar` (subtle localized thinking badge when `isThinking` is true) and `SittuyinMatchWorkspace` (pass `isOpponentThinking`, disable board interaction while bot is thinking, surface Rematch plus Swap Sides buttons on game over for `local_bot`), satisfies **AC-4**, **AC-8**, **AC-10**.
7. Update `apps/web/src/routes/$locale/play.tsx` with the third `vs_bot` mode tab, URL search param parsing (`mode`, `difficulty`, `side`, `tc`), inline bilingual setup controls (difficulty, side, time control), and Paraglide messages in `apps/web/messages/en.json` and `apps/web/messages/my.json`, plus route/UI component tests, satisfies **AC-1**, **AC-2**, **AC-8**, **AC-10**.

## Consequences

**Positive**:
- Players get instant offline Sittuyin gameplay across three distinct skill levels with zero server compute cost and zero network latency.
- 100% rule alignment with `@sittuyin/engine` eliminates FEN/UCI translation bugs, especially around simultaneous hidden setup and Sit ke myin promotions.
- Pure TypeScript `packages/sittuyin-ai` stays fast to test in Node/Vitest and can later power server side bots or post game move analysis.
- Clean `BotEngineClient` abstraction makes adding a Fairy Stockfish WASM Grandmaster tier later a drop in client swap.

**Negative / tradeoffs**:
- Pure TypeScript search in a single Web Worker caps Master strength around strong amateur / club level rather than grandmaster level (unlike C++/WASM Stockfish with NNUE).
- Adding a new workspace package (`packages/sittuyin-ai`) introduces one more Turborepo build/typecheck target to maintain.
- Client side search CPU usage varies by device (older mobile phones will search fewer nodes within the same millisecond budget, though iterative deepening guarantees a valid move on time).

**Neutral**:
- Bot matches stay ephemeral in memory, consistent with Pass and Play and Sandbox; players cannot share bot replay links unless a future spec adds local export or unrated DB persistence.

## Follow-up

- [ ] Root `AGENTS.md` does not exist yet; consider running `/sync` or creating root `AGENTS.md` to record monorepo conventions and installed community skills (`vitest`, `shadcn`, `tailwind-4-docs`, `tanstack-start-best-practices`, `turborepo`).
- [ ] Optional future enhancement: add a fourth Grandmaster tier backed by single threaded Fairy Stockfish WASM + Sittuyin NNUE behind the same `BotEngineClient` interface once players outgrow Master level.
