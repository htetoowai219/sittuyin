# Code Review: Production Deployment, CI/CD Pipeline & Observability (`2026-12-01`)

- **Project Mode:** Production / Commercial
- **Scope:** 32 files (uncommitted changes on `main`, excluding `.agents/`, `skills-lock.json`, and `pnpm-lock.yaml`)
- **Reviewer:** Fresh-eyes read-only `Staff Code Reviewer` subagent
- **Verdict:** Blocked → **Resolved & Re-Verified** (all 1 Blocker, 2 Majors, 4 Minors, and 3 Nits fixed and re-verified)

## Summary
The deployment, CI/CD, and dual-Sentry architecture cleanly implements AC-1..AC-7 with strong secrets hygiene, fail-closed migration guards, and testable operational scripts. However, one verified CI blocker (`DATABASE_URL` leaking into `apps/web` during Playwright E2E in GitHub Actions) and two major production reliability bugs (a competing Colyseus `SIGTERM` listener racing with `shutdown.ts`, and a mid-drain `/health` error path that leaves the live server locked in maintenance mode) should be resolved before merging.

## Blockers
### 🔴 CI Playwright E2E leaks `DATABASE_URL` into `apps/web` — `playwright.config.ts:44-53`
- **Problem:** `.github/workflows/ci.yml:34-40` sets `DATABASE_URL` at the job level, and `playwright.config.ts` spreads `...process.env` into `@sittuyin/web`'s `webServer.env` without clearing `DATABASE_URL`. In CI, `mintMatchJoinTicketFn` (`apps/web/src/server/match-ticket.ts:320-327`) calls `createEdgeDb(DATABASE_URL)` using `@neondatabase/serverless` HTTP/WS against plain TCP `postgres:16`, throwing a transport error instead of `CONFIG_ERROR: DATABASE_URL is required` and bypassing the `import.meta.env.DEV` guest-cookie fallback.
- **Impact:** `e2e/online-match.spec.ts` will fail 100% of the time in GitHub Actions CI on room creation.
- **Suggested Fix:** Explicitly set `DATABASE_URL: ""` and `DATABASE_URL_UNPOOLED: ""` in `@sittuyin/web`'s `webServer.env` inside `playwright.config.ts` while preserving `DATABASE_URL` for `@sittuyin/server` (`pg.Pool`).

## Major
### 🟠 Competing `SIGTERM`/`SIGINT` handlers race between Colyseus and `shutdown.ts` — `apps/server/src/app.config.ts:74-78`
- **Problem:** `defineServer({ ... })` does not set `gracefullyShutdown: false`, so `@colyseus/core` registers its own `SIGTERM`/`SIGINT` listener alongside `registerShutdownHandlers(...)` in `apps/server/src/index.ts:19-29`. Because `SittuyinRoom.onBeforeShutdown()` fires `void this.handleServerShutdown(...)` without returning a promise, Colyseus's handler can call `process.exit(0)` before `closeSharedServerDb()` and `Sentry.close(2000)` finish.
- **Impact:** Production deploys/restarts can terminate in-flight DB pool closes and drop Sentry error flushes.
- **Suggested Fix:** Pass `gracefullyShutdown: false` to `defineServer({ ... })` in `apps/server/src/app.config.ts` so `shutdown.ts` is the sole signal owner.

### 🟠 Transient `/health` error mid-drain leaves production locked in maintenance mode — `scripts/deploy-server-drain.mjs:124-131`
- **Problem:** After `POST /admin/maintenance` locks the server, any transient 5xx or network error on `GET /health` throws and exits `1`. In `.github/workflows/deploy.yml:103`, the unlock step is gated on `if: failure() && steps.drain.outcome == 'success'`, so it is skipped when `drain` fails mid-poll. Neither `fetchImpl` call sets a request timeout (`AbortSignal.timeout`).
- **Impact:** A single transient `/health` hiccup during the 60s drain aborts the deploy while leaving the live server rejecting players with `503` until manually unlocked.
- **Suggested Fix:** Treat transient `GET /health` failures in the poll loop as retryable warnings until the deadline (or auto-unlock in a `catch` block once locked), and add `signal: AbortSignal.timeout(10_000)` to `fetchImpl` calls.

## Minor & Nits
- 🟡 `apps/web/src/routes/__root.tsx:79-81` & `apps/web/src/lib/sentry.client.ts:27-32` — Child `RootErrorBoundary` `useEffect` can run before parent `RootDocument` finishes dynamic `initClientSentry()`; call `initClientSentry()` at the start of `captureClientException(error)` so initial-render errors are never dropped.
- 🟡 `apps/web/vite.config.ts:49-59` — Add `sourcemaps: { filesToDeleteAfterUpload: ["./dist/**/*.map"] }` to `sentryVitePlugin(...)` so hidden `.js.map` files are not published as public Worker static assets.
- 🟡 `.github/workflows/deploy.yml:90-91` — Pin `superfly/flyctl-actions/setup-flyctl` to a specific version tag or commit SHA instead of `@master`.
- 🟡 `apps/web/src/routes/$locale/room.$roomId.tsx:459-473` — Guard cleanup with a `cleanedUp` flag on `currentEntry` and call `void outcome.room.leave(true)` whenever `currentEntry.subscribers <= 0` so rapid navigation away never orphans a handoff room or double-leaves.
- ⚪ `.github/workflows/deploy.yml:112-128` — Fail fast if `FLY_SERVER_URL` is empty and assert `"maintenanceLocked":false` in addition to `"ok":true` in the post-deploy `/health` check.
- ⚪ `packages/db/scripts/migrate-prod.mjs:31-35` — Also check `parsed.hostname === "[::1]"` because WHATWG `URL.hostname` preserves brackets for IPv6 literals.
- ⚪ `apps/web/src/routes/$locale/room.$roomId.tsx:162-163` — Inline the single-use `rawRoomId` variable.

## Strengths
- **Strong secrets & fail-closed hygiene:** Zero secrets in `fly.toml`, `wrangler.jsonc`, or workflows; `migrate-prod.mjs` strictly enforces `DATABASE_URL_UNPOOLED` and rejects `-pooler` hosts; `apps/server/Dockerfile` uses lockfile-based `pnpm deploy --prod` running as non-root `node`; and `mintMatchJoinTicketFn`'s guest-cookie fallback is strictly gated on `import.meta.env.DEV`.
- **Clean, testable operational boundaries:** Extracting `apps/server/src/shutdown.ts` and `scripts/deploy-server-drain.mjs` with injected dependencies enables fast, deterministic Vitest coverage, and `createClientOnlyFn` in `__root.tsx` cleanly keeps `@sentry/react` out of the Cloudflare Worker SSR bundle.
- **Practical CI/CD & E2E design:** Deterministic Playwright specs (`data-testid`s + fixed presets), `deploy.yml` concurrency protection (`cancel-in-progress: false`) with `skip_drain` override, and a concise operations runbook in `docs/operations/deployment.md`.
