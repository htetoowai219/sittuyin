# 0004. Play vs Sittuyin AI bot: Rationale and decision record

## Context

Sittuyin players visiting `/$locale/play` currently have two offline modes (`local_pass_and_play` and `local_sandbox`) plus online matchmaking under `/$locale/online`. When no human opponent is online, or when a newcomer wants to learn Sittuyin's simultaneous hidden setup and Sit ke myin promotion rules without rating pressure, there is no AI opponent to play against.

Any bot solution must fit the existing monorepo architecture (`packages/sittuyin-engine` as the single source of truth for rules, `apps/web` running TanStack Start on Cloudflare Workers with Paraglide `/my` and `/en` localization and `SittuyinMatchWorkspace` driven by `MatchAdapter`). It must run entirely in the browser without adding backend compute costs, keep the UI smooth at 60fps while searching, support both untimed and timed matches, and respect Sittuyin's exact rules (simultaneous hidden setup, pawn promotion on Sit ke myin squares, and draw rules).

## Options considered

### Option 1: Pure TypeScript `@sittuyin/ai` workspace package in a native Vite Web Worker

Create a new pure TypeScript package `packages/sittuyin-ai` depending only on `@sittuyin/engine`, implementing difficulty scaled hidden setup selection and an iterative deepening alpha beta + quiescence + transposition table search engine. Run it from `apps/web` inside a native Vite module Web Worker behind a `BotEngineClient` interface with an automatic async main thread fallback.

**Pros**:
- Guaranteed 100% rule fidelity with `@sittuyin/engine` (zero FEN/UCI dialect translation bugs for simultaneous setup or Sit ke myin promotion).
- Tiny bundle (~10 KB gzipped), instant startup on mobile and desktop, zero `COOP`/`COEP` header constraints (no risk to Google OAuth popups), and no GPLv3 licensing obligations.
- Pure TypeScript package is fast to unit test in Vitest and cleanly decoupled from React/DOM, making it reusable for future server bots or hints.
- Behind `BotEngineClient`, a WebAssembly engine can still be plugged in later without changing `BotMatchAdapter` or UI code.

**Cons**:
- Playing strength tops out around strong club / amateur level rather than grandmaster level.
- Requires writing and tuning Sittuyin evaluation heuristics (piece values, piece square tables, Sit ke myin promotion awareness) by hand.

### Option 2: Hybrid TypeScript setup plus Fairy Stockfish WASM (`ffish-es6`)

Keep hidden setup selection in TypeScript, and delegate middlegame/endgame move search to Fairy Stockfish compiled to WebAssembly (optionally with a community `sittuyin-*.nnue` neural network).

**Pros**:
- Superhuman / grandmaster ceiling at Master level with proven Stockfish search and NNUE evaluation.
- Supports built in UCI `Skill Level` and `UCI_Elo` controls.

**Cons**:
- Fairy Stockfish uses alternating drop setup rather than simultaneous hidden setup and has subtle notation differences for Sit ke myin promotions, requiring a fragile FEN/UCI bridge to `@sittuyin/engine`.
- Multi megabyte WASM (and NNUE) asset download slows first play on mobile networks.
- Multithreaded WASM requires `SharedArrayBuffer` with strict `COOP: same-origin` and `COEP: require-corp` headers, which can break Google OAuth popups and cross origin assets; single threaded WASM avoids headers at lower speed.
- Licensed under GPLv3, introducing copyleft compliance requirements when distributing the engine bundle.

### Option 3: Pure TypeScript AI engine placed directly inside `apps/web/src/lib/bot`

Write the same TypeScript search and evaluation code directly inside `apps/web` without creating a new workspace package.

**Pros**:
- Zero workspace scaffolding (`package.json`, `tsconfig.json`, Turborepo config).
- Slightly faster initial setup.

**Cons**:
- Couples pure game search algorithms to the web app bundle and test environment.
- Harder to reuse later from `apps/server` (for example, server side bot rooms or automated replay evaluation) without refactoring into a package anyway.

### Option 4: Train a custom neural network (NNUE or AlphaZero style) from scratch

Build a self play training pipeline to train a bespoke neural network for Sittuyin and deploy weights to the browser.

**Pros**:
- Could eventually discover novel Sittuyin opening and middlegame patterns tailored to simultaneous hidden setup.

**Cons**:
- Multi week machine learning research and GPU compute project far outside the scope of shipping a playable client bot.
- Still requires a fast search engine to execute the network at play time; if NNUE strength is ever desired, adopting Fairy Stockfish's existing Sittuyin NNUE is vastly more practical.

## Rationale

Option 1 best fits the project's actual constraints: exact rule fidelity, fast mobile load, zero server cost, and clean compatibility with Better Auth Google OAuth and Cloudflare Workers deployment. Sittuyin's simultaneous hidden setup and Sit ke myin promotion rules are already rigorously tested in `@sittuyin/engine`; building `@sittuyin/ai` directly on top of it removes an entire class of subtle translation bugs that a Fairy Stockfish bridge would introduce. At the same time, placing the engine in `packages/sittuyin-ai` behind a typed `BotEngineClient` interface keeps the architecture modular: the team gets fast Node unit tests today, a responsive Web Worker experience for Beginner, Intermediate, and Master players, and a clean seam to add a single threaded Fairy Stockfish WASM Grandmaster tier later if demand warrants the bundle size and GPLv3 compliance work.

## Engine landscape notes (from design discovery)

- **Fairy Stockfish**: Open source GPLv3 derivative of Stockfish supporting 90+ regional chess variants including Sittuyin, with both handcrafted evaluation and community trained `sittuyin-*.nnue` neural networks.
- **Browser WASM builds (`ffish.js` / `ffish-es6` / `fairy-stockfish.wasm`)**: Used by projects like PyChess for client side variant analysis. Multithreaded builds require `SharedArrayBuffer` gated on `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`; single threaded builds work without those headers.
- **Setup phase difference**: Fairy Stockfish models Sittuyin setup as alternating single piece drops, whereas `@sittuyin/engine` implements simultaneous hidden officer placement. Therefore, even a future Fairy Stockfish integration will continue using `@sittuyin/ai`'s hidden formation selector for the setup phase.
