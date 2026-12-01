# Code Review: Play vs Sittuyin AI bot (spec 0004) (`2026-12-01`)

- **Project Mode:** Production / Commercial (inferred; no `docs/scope/SCOPE.md` in repo)
- **Scope:** 24 files (uncommitted working-tree changes on `main`, excluding lockfiles, `dist/`, and `.agents/skills/`)
- **Reviewer:** Fresh-eyes read-only Staff review subagent (`pro`)
- **Verdict:** Blocked

## Summary
The overall architecture—pure TypeScript `@sittuyin/ai` built directly on `@sittuyin/engine`, Web Worker isolation behind `BotEngineClient`, `useBotMatchAdapter`, and full bilingual `/en` + `/my` UI wiring—is cleanly structured and enforces engine validation and hidden-setup masking. However, two correctness bugs in the search engine (root windowing + fail-hard quiescence breaking `topK` move selection on timeout, and double-counting the root position in threefold repetition checks) along with main-thread fallback freezes, clock-zero flagging gaps, stale draw-offer evals, hot-path performance issues, and missing AC test coverage must be resolved before merge.

## Blockers

### 🔴 Intermediate bot plays ~50/50 blunders whenever depth 4 times out — `packages/sittuyin-ai/src/search.ts:510-511`
- **Problem:** `useAccurateWindow` is only enabled when `depth === config.maxDepth` (`search.ts:510`), and `quiesce` is fail-hard (`return beta` at `search.ts:185,231`). At depths 1–3, worse root moves triggering beta cutoffs return `-beta === alpha === best.scoreCp`.
- **Impact:** Whenever `intermediate` (default difficulty) fails to finish depth 4 within 600ms (or 80–300ms under low-clock scaling), `bestCandidates` falls back to depth 3 where losing blunders tie `best.scoreCp` at `0cp` diff, causing `selectMoveFromCandidates` (`search.ts:400-427`) to pick blunders ~50% of the time.
- **Suggested Fix:** Whenever `config.topK > 1`, search root moves with a wide window (`Math.max(-INFINITY_SCORE, alpha - config.randomWindowCp - 1)` or `-INFINITY_SCORE`) at every iterative deepening depth, and make `quiesce` fail-soft (`return standPat` / `return alpha`) or filter fail-low bounds from `eligible` candidates.

### 🔴 Current position is double-counted in repetition detection — `packages/sittuyin-ai/src/search.ts:469-476`
- **Problem:** `bot-match-adapter.ts:441` builds `historyFens` from `current.historyStates.map(toFen)` (which already includes `current.gameState` as its final element), while `searchBestMove` loops over `options.historyFens` and then unconditionally increments `rootKey = fenPositionKey(toFen(state))` a second time (`search.ts:475-476`).
- **Impact:** Any root position starts with count `2` in `repetitionCounts`, so a single return (`ply = 2`, 2-fold repetition) hits `if (seen >= 2) return 0` (`search.ts:264`) and is falsely scored as a threefold draw (`0cp`).
- **Suggested Fix:** Pass `current.historyStates.slice(0, -1).map(toFen)` in `bot-match-adapter.ts:441`, and defensively skip incrementing `rootKey` in `search.ts:475-476` when the final `historyFens` entry already matches `rootKey`.

## Major

### 🟠 `depth === 1` timeout poisons candidate list with unsearched `0cp` moves — `packages/sittuyin-ai/src/search.ts:522-536`
- **Problem:** `if (ctx.timedOut && depth > 1)` skips aborting at `depth === 1`. After timeout, remaining root moves hit `checkTimeout` (`search.ts:250-251`), return `0`, and are pushed to `iterationCandidates` with `scoreCp: 0`.
- **Impact:** Under low-time budgets (`80ms`), if evaluated moves are negative (e.g. `-80cp`), unsearched moves sort ahead of them with `0cp` and get played.
- **Suggested Fix:** Abort on `if (ctx.timedOut)` at `depth === 1` as well, keeping only evaluated moves (or falling back to `legalMoves[0]` if none finished).

### 🟠 Cancelled or timed-out searches block new matches and freeze the main UI thread — `apps/web/src/lib/bot/bot-engine-client.ts:227-229,281-289`
- **Problem:** `cancelInFlight()` (`bot-match-adapter.ts:240-244`) only bumps `activeRequestIdRef` without terminating a busy worker. Starting a new match queues `selectSetup` behind an active Master search; if `selectSetup` hits its `3000ms` timeout, `resetWorker()` rejects the abandoned `searchMove`, whose catch block (`bot-engine-client.ts:288`) runs `this.fallback.searchMove(req)` synchronously on the main UI thread for up to `2000ms`.
- **Impact:** Switching difficulty or clicking New Match mid-Master search delays setup and can freeze the main UI thread for 2 seconds for an already-cancelled match.
- **Suggested Fix:** Add an explicit `cancelPending()` / `terminateAndRespawn()` method on `BotEngineClient` called when resetting/switching mid-search (rejecting superseded requests without invoking fallback), and cap worker-failure fallback budget to a fast emergency limit (`<= 80ms` or first legal move).

### 🟠 Stale `lastBotEvalCp` and main-thread synchronous search in draw offers — `apps/web/src/lib/adapters/bot-match-adapter.ts:724-730,765-780`
- **Problem:** `dispatchMove` does not clear `lastBotEvalCp`, `draw-btn` (`SittuyinMatchWorkspace.tsx:1244-1255`) stays clickable while `isOpponentThinking` is true, and when `lastBotEvalCp === null`, `requestDraw` runs `shouldAcceptDrawOffer` synchronously on the main thread (`search.ts:599`, 150ms search, violating AC-6). Also, on `beginner`, `shouldAcceptDrawOffer` uses a randomized candidate's score rather than the best move's eval.
- **Impact:** A player who blunders and immediately offers a draw while the bot is thinking is judged on stale pre-blunder eval; when `lastBotEvalCp` is null, clicking Offer Draw blocks the main thread for 150ms.
- **Suggested Fix:** Clear `lastBotEvalCp: null` on human moves, disable `draw-btn` while `isOpponentThinking` (or evaluate draw offers asynchronously via `BotEngineClient`), and compute deterministic best-move eval inside `shouldAcceptDrawOffer`.

### 🟠 Clock reaching `0ms` on move commit bypasses timeout flagging — `apps/web/src/lib/adapters/bot-match-adapter.ts:505-524,703-722`
- **Problem:** When remaining time reaches `0` in `commitBotMove` (`afterMoveMs === 0`) or `dispatchMove` (`remaining === 0`), increment is skipped but the move is still applied and `activeSide` switches to the opponent instead of declaring a timeout loss.
- **Impact:** A flagged player who moves between 100ms clock ticks can continue playing on `00:00.0` or even deliver checkmate after flagging.
- **Suggested Fix:** When remaining time hits `0` on commit, immediately set `extraOutcome: { status: "win", winner: oppositeSide(movingSide), reason: "timeout" }`, stop the clock (`activeSide: null`), and reject/skip applying the post-flag move.

### 🟠 Search hot-path performance bottlenecks — `packages/sittuyin-ai/src/search.ts:179-236,262,481` & `packages/sittuyin-ai/src/eval.ts:115-120`
- **Problem:** (1) `negamax` calls `fenPositionKey(toFen(state))` on every non-root node (`search.ts:262`), including leaves; (2) `searchBestMove` allocates a fresh 65,536-entry `TranspositionTable` every turn (`search.ts:481`) instead of reusing one per match; (3) `quiesce` skips `maxQuiescenceDepth` when `inCheck` (`search.ts:190`), allowing check-evasion recursion to `MAX_PLY` (64); (4) `evaluatePosition` allocates typed arrays and 4 JS arrays on every leaf (`eval.ts:115-120`).
- **Impact:** Reduces node throughput in pure JS (limiting Master depth) and risks quiescence slowdowns on long checking sequences.
- **Suggested Fix:** Track repetitions via `bigint` Zobrist hashes, reuse a bounded `TranspositionTable` cleared on new match, cap check evasions in `quiesce` (e.g. `maxQuiescenceDepth + 4`), and reuse scratch buffers in `eval.ts`.

### 🟠 Test coverage gaps for critical spec invariants (`AC-5`–`AC-9`) — `packages/sittuyin-ai/src/search.test.ts` & `apps/web/src/**.test.*`
- **Problem:** Missing tests for mate-in-2 (TT mate-score ply normalization), repetition avoidance, timeout budget, `shouldAcceptDrawOffer` with `lastBotEvalCp: null`, `intermediate` capture check (`search.test.ts:63` only tests `master`), `FakeWorker.emitError()` (`bot-engine-client.test.ts:49`), stale `requestId` / post-`dispose()` rejections, timed clock timeout win (`AC-9`), accepted draw offer (`<= -50cp`), mid-search difficulty/side cancellation (`AC-7`), and Rematch/Swap Sides UI (`-play.test.tsx`).
- **Impact:** Several of the blockers and majors above went undetected because those paths were untested.
- **Suggested Fix:** Add deterministic unit/integration tests for each missing AC path.

## Minor & Nits
- 🟡 `packages/sittuyin-ai/src/eval.ts:102-210` — Spec `AC-5` mentions mobility in evaluation, which is currently omitted; add a lightweight mobility term or update spec `0004`.
- 🟡 `apps/web/src/routes/$locale/play.tsx:203-205` — `useState(() => resolveBotHumanSide(search.side ?? "red"))` calls `Math.random()` during SSR and hydration when `?mode=vs_bot&side=random`, risking hydration mismatch; resolve `"random"` on client mount.
- 🟡 `apps/web/src/lib/adapters/bot-match-adapter.ts:589-602` — `dispatchSetup` blocks `{ kind: "unlock" }` while `setupReady[humanSide]` is true during the brief window before `selectSetup` finishes; allow `"unlock"` in setup phase.
- 🟡 `apps/web/src/lib/adapters/bot-match-adapter.ts:491,497` — Error-recovery `setInternal` calls do not sync `internalRef.current`.
- 🟡 `apps/web/src/routes/$locale/play.tsx:172-175,257-261` — Clicking Rematch with `side="random"` triggers a double reset when the random side flips (`onNewMatch` + `resetMatch` + `configKey` effect).
- ⚪ `packages/sittuyin-ai/src/search.ts:451-456` — Single-legal-move fast path uses `-evaluatePosition(next.value)` instead of checking `evaluateTerminal` (forced mate-in-1 reports material eval).
- ⚪ `apps/web/src/lib/bot/bot.worker.ts:55` — Guard `req` before reading `req.requestId` in the worker `catch` block.
- ⚪ `apps/web/src/lib/bot/bot-engine-client.ts:287` — Remember persistent worker init failures so `ensureWorker()` does not retry constructing a blocked worker on every move.
- ⚪ `packages/sittuyin-ai/src/search.test.ts:182` — Remove unused `fenAfter` field from `lateState` test fixture.

## Strengths
- **Strict rule authority & privacy boundary:** Every bot setup (`applyBotSetupPlacements`), move (`commitBotMove`), and validation (`validateSetupPlacements`) passes through `@sittuyin/engine`, and `toPlayerView` + deferred `historyStates` keep all 8 bot officers masked during setup (`bot-match-adapter.ts:327,614,813`).
- **Clean protocol & bilingual parity:** `bot-protocol.ts`, `PlayerHudBar.tsx`, `SittuyinMatchWorkspace.tsx`, and the 16 new keys in `en.json` / `my.json` are well-typed, cleanly separated, and maintain 1:1 localization parity with zero dead keys.
