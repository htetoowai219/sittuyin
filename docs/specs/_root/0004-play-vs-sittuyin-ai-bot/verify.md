# Verify: Play vs Sittuyin AI bot · spec 0004 · updated 2026-12-01
_Steps derived from spec 0004 acceptance criteria and value sourcing table. `/check verify` runs these; `/test` locks the durable ones._

## UI / manual
- [x] Visit `/en/play` with no query params -> Pass and Play is selected by default, Play vs Bot tab is visible, bot setup controls are hidden -> AC-1
- [x] Visit `/en/play?mode=vs_bot&difficulty=master&side=black&tc=rapid_10_5` -> Play vs Bot mode is active with Master, Black, and Rapid 10+5 selected; invalid params like `?mode=invalid&difficulty=unknown` silently fall back to defaults -> AC-1
- [x] Switch between `/en/play?mode=vs_bot` and `/my/play?mode=vs_bot` -> difficulty, side, time control selectors, thinking indicator, and bot HUD name (`Sittuyin Bot · Intermediate` vs `စစ်တုရင်ဘော့ · အလယ်အလတ်`) update to the active locale with no rating shown -> AC-2, AC-10
- [x] Start a bot match as Black (`side=black`) -> during setup, the bot's Red officers stay completely hidden on the board; after you lock your setup, the match enters playing phase and the bot immediately plays a legal opening move while showing the pulsing Thinking badge and locking board input -> AC-3, AC-4
- [x] Change difficulty, side, or time control, click New Match, or switch to Pass and Play while the bot is thinking -> the in flight search cancels cleanly and no stale bot move appears in the new match -> AC-7
- [x] During a bot match, click Offer Draw in an equal opening -> bot declines and a localized toast appears; click Resign -> match ends as a bot win by resignation -> AC-8
- [x] After a bot match finishes, click Rematch -> fresh match starts with the same settings; click Swap Sides -> fresh match starts with Red and Black flipped -> AC-8
- [x] Start a timed bot match (`tc=rapid_10_5`), confirm setup -> both clocks tick during active turns, bot speeds up under low time, and if the bot clock reaches zero you win by timeout -> AC-9
- [x] Reload `/en/play?mode=vs_bot` mid game -> a fresh match starts cleanly with no localStorage or database state persisted -> AC-10

## Commands
- [x] `pnpm --filter @sittuyin/ai test` -> all 11 setup, search, evaluation, Zobrist TT, and draw offer tests pass -> AC-3, AC-5, AC-8
- [x] `pnpm --filter @sittuyin/web test` -> all 59 web tests pass including worker fallback, stale request cancellation, timed budget scaling, and bilingual route rendering -> AC-1, AC-2, AC-4, AC-6, AC-7, AC-9, AC-10
- [x] `pnpm --filter @sittuyin/ai typecheck && pnpm --filter @sittuyin/web typecheck` -> zero TypeScript errors -> AC-5, AC-6
- [x] `pnpm --filter @sittuyin/web build` -> production client, worker, and server bundles build cleanly -> AC-6

## Acceptance-criteria coverage
- AC-1 covered by UI steps 1, 2 and web route tests · AC-2 covered by UI step 3 and web route tests · AC-3 covered by UI step 4 and `@sittuyin/ai` setup tests · AC-4 covered by UI step 4 and `bot-match-adapter` tests · AC-5 covered by `@sittuyin/ai` search tests · AC-6 covered by `bot-engine-client` tests and production build · AC-7 covered by UI step 5 and `bot-match-adapter` cancellation tests · AC-8 covered by UI steps 6, 7 and adapter/AI draw tests · AC-9 covered by UI step 8 and adapter budget tests · AC-10 covered by UI steps 3, 9 and route/adapter tests
