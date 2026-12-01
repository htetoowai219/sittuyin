# 01. Production Deployment, CI/CD Pipeline & Observability

- **Date:** 2026-12-01
- **Phase:** 01 — Production Deployment, CI/CD Pipeline & Observability
- **Project Mode:** Production / Commercial
- **Build Approach:** Tracer Bullet
- **Status:** Verified
- **Stack & Libraries:** Fly.io (`sin`, Node 22 multi-stage Docker), Cloudflare Workers (`wrangler` 4, `@cloudflare/vite-plugin`), Neon PostgreSQL + Drizzle Kit (`drizzle-kit check` / `migrate`), Sentry (`@sentry/node`, `@sentry/cloudflare`, `@sentry/react`, `@sentry/vite-plugin`), Playwright (`@playwright/test`, Chromium), Vitest, Biome, GitHub Actions (`pnpm@12.15.0` + Turborepo)
- **Convention Skills:** `cloudflare`, `workers-best-practices`, `wrangler`, `neon-drizzle`, `neon-postgres`, `sentry-sdk-setup`, `playwright-best-practices`, `vitest`, `turborepo`, `colyseus`

## Summary
This phase operationalizes Sittuyin for production across its split runtime architecture: containerizing and deploying `apps/server` (Colyseus 0.18) to Fly.io Singapore with a pre-deploy maintenance drain and graceful `SIGTERM` shutdown, configuring `apps/web` (TanStack Start) for Cloudflare Workers with secrets management and bundle size enforcement, hardening Neon PostgreSQL Drizzle migrations, wiring Sentry error tracking across both runtimes (two Sentry projects, optional build-time source maps), and establishing GitHub Actions CI (Vitest + Playwright Chromium E2E) and manual/tag-triggered CD.

## Rationale & Trade-Offs
- **Chosen direction:** Manual `workflow_dispatch` (or `v*` release tag) for production deploys paired with automatic CI on every PR and push to `main`. Because `apps/server` runs as a single stateful Fly.io Singapore machine holding live Sittuyin rooms in memory, deliberate release triggers prevent doc or UI merges from interrupting active player matches.
- **Runner-up considered:** Path-filtered auto-deploy on push to `main`. Skipped because coordinated schema + server + web releases are safer when triggered explicitly with a single target selector (`all | db | server | web`).
- **Trade-off accepted:** Active matches exceeding the 60-second pre-deploy maintenance drain window are terminated cleanly via `CloseCode.SERVER_SHUTDOWN` with zero rating penalty rather than adding Redis presence and multi-machine rolling drain infrastructure at launch. In CI E2E, `apps/web` exercises signed guest-cookie identity while `packages/db` (`db:migrate`) and `apps/server` (`pg.Pool`) verify real PostgreSQL persistence against a standard `postgres:16` service container—avoiding a third-party Neon WebSocket proxy container in CI.

## Requirements & Acceptance Criteria
- **AC-1 (Fly.io Server Container & Graceful Shutdown):** `apps/server/Dockerfile` builds a production Node 22 image for `@sittuyin/server` from the monorepo root; `apps/server/fly.toml` enforces `sin` region, `min_machines_running = 1`, `auto_stop_machines = "off"`, `kill_signal = "SIGTERM"`, `kill_timeout = "30s"`, and `/health` checks. On `SIGTERM` or `SIGINT`, the server invokes `maintenanceController.shutdownAllRooms()`, closes the shared `pg.Pool`, flushes Sentry, and exits cleanly.
- **AC-2 (Pre-Deploy Maintenance Drain):** `scripts/deploy-server-drain.mjs` authenticates to `POST /admin/maintenance` (HTTP Basic Auth via `MONITOR_AUTH_SECRET`), locks new matchmaking and notifies live rooms, polls `GET /health` every 3s up to `DRAIN_TIMEOUT_S` (default `60`), exits `0` immediately when `activeRooms === 0` or when the timeout elapses, and supports an `--unlock` rollback mode if a deploy is aborted before rollout.
- **AC-3 (Cloudflare Workers Production Config & Bundle Budget):** `apps/web/wrangler.jsonc` enables Cloudflare Workers observability and `version_metadata` (`CF_VERSION_METADATA`), documents all required runtime secrets vs. non-secret `vars`, and `scripts/check-worker-size.mjs` enforces that the compressed Worker bundle stays strictly under the 3 MB free-tier limit.
- **AC-4 (Neon Drizzle Migration Safety):** `packages/db` provides `db:check` (migration integrity/drift verification) and `db:migrate` configured to use `DATABASE_URL_UNPOOLED`; production migration execution fails fast if `DATABASE_URL_UNPOOLED` is absent, and CI validates migrations against a clean `postgres:16` database.
- **AC-5 (Dual-Project Sentry Observability):**
  - `apps/server` (`sittuyin-server` project) initializes `@sentry/node` in `src/instrument.ts` before Express/Colyseus boot, captures unhandled Express errors via `Sentry.setupExpressErrorHandler(app)`, preserves existing `persistence.ts` capture calls, and cleanly no-ops when `SENTRY_DSN` is unset.
  - `apps/web` (`sittuyin-web` project) wraps the Worker `fetch` handler in `src/server.ts` with `@sentry/cloudflare` (`withSentry`) using `SENTRY_DSN_WEB` and `CF_VERSION_METADATA.id`, initializes lightweight `@sentry/react` (replay disabled) in the browser when `VITE_SENTRY_DSN` is set, captures uncaught route/render errors in `__root.tsx`, and uploads hidden source maps via `@sentry/vite-plugin` only when `SENTRY_AUTH_TOKEN` is set (never failing local builds without it).
- **AC-6 (GitHub Actions CI with Vitest & Playwright E2E):** `.github/workflows/ci.yml` runs on PRs and pushes to `main`: Biome lint, Turborepo typecheck & build, Vitest suite across all packages/apps, `drizzle-kit check` + `db:migrate` against a `postgres:16` service container, Worker bundle size check, and headless Chromium Playwright E2E specs covering (1) landing & Myanmar/English locale switching, (2) Play vs AI setup + legal move, and (3) 2-tab Online Colyseus match flow.
- **AC-7 (Production Deploy Workflow & Ops Runbook):** `.github/workflows/deploy.yml` triggers on manual `workflow_dispatch` (input `target: all | db | server | web`, optional `drain_timeout_s`) or `v*` tag push, runs ordered jobs (`migrate-db` → `deploy-server` with drain + post-deploy `/health` check → `deploy-web` with post-deploy HTTP 200 smoke check), and `docs/operations/deployment.md` documents exact Fly.io, Cloudflare Wrangler, Neon, Sentry, and GitHub Actions secret setup and rollback procedures.

## Technical Design

### Files & Module Layout
- **Fly.io & Server (`apps/server/` & `scripts/`):**
  - `apps/server/Dockerfile` *(new)* — Multi-stage `node:22-slim` + `pnpm@12.15.0` build using `pnpm deploy --filter @sittuyin/server --prod` to produce a minimal runtime image running `node build/index.js` as non-root `node` user.
  - `.dockerignore` *(new)* — Excludes `node_modules`, `.git`, `.turbo`, `.wrangler`, `e2e`, `docs`, `playwright-report`, and local `.env*` files from Docker build context.
  - `apps/server/fly.toml` *(modify)* — Add `kill_signal = "SIGTERM"`, `kill_timeout = "30s"`, and `[build] dockerfile = "apps/server/Dockerfile"`.
  - `apps/server/src/instrument.ts` *(new)* — Side-effect bootstrap calling `Sentry.init({ dsn, environment, release, tracesSampleRate })` only when `SENTRY_DSN` is non-empty.
  - `apps/server/src/index.ts` *(modify)* — Import `./instrument.js` as the very first import; register idempotent `SIGTERM` and `SIGINT` handlers that call `maintenanceController.shutdownAllRooms()`, `Sentry.close(2000)`, and `process.exit(0)` (with a hard fallback timer below `kill_timeout`).
  - `apps/server/src/app.config.ts` *(modify)* — Register `Sentry.setupExpressErrorHandler(app)` after all routes so unhandled Express errors report to Sentry.
  - `apps/server/test/shutdown.test.ts` *(new)* — Unit test verifying graceful shutdown handler invokes `maintenanceController.shutdownAllRooms()` once even on duplicate signals.
  - `scripts/deploy-server-drain.mjs` *(new)* — Zero-dependency Node 22 ESM CLI script for pre-deploy maintenance lock, `/health` polling, early exit on `activeRooms === 0`, timeout cap, and `--unlock` flag.
  - `scripts/deploy-server-drain.test.ts` *(new)* — Vitest unit tests (mocked `fetch`) verifying Basic Auth header, early exit on `activeRooms === 0`, timeout cap exit, and `--unlock`.
- **Cloudflare Workers & Web (`apps/web/` & `scripts/`):**
  - `apps/web/package.json` *(modify)* — Add `@sentry/cloudflare`, `@sentry/react`, and devDependency `@sentry/vite-plugin`.
  - `apps/web/wrangler.jsonc` *(modify)* — Add `"observability": { "enabled": true }`, `"version_metadata": { "binding": "CF_VERSION_METADATA" }`, and non-secret `"vars"` (`NODE_ENV: "production"`).
  - `apps/web/src/server.ts` *(modify)* — Wrap the default Worker export with `Sentry.withSentry((env) => ({ dsn: env.SENTRY_DSN_WEB, release: env.CF_VERSION_METADATA?.id, environment: env.NODE_ENV ?? "production", tracesSampleRate: 0.1 }), { fetch(...) })`; no-ops safely when `SENTRY_DSN_WEB` is unset.
  - `apps/web/src/lib/sentry.client.ts` *(new)* — Browser-only `initClientSentry()` using `@sentry/react` (no `replayIntegration`, `tracesSampleRate: 0.1`, guarded by `typeof window !== "undefined"` and non-empty `import.meta.env.VITE_SENTRY_DSN`).
  - `apps/web/src/routes/__root.tsx` *(modify)* — Call `initClientSentry()` once on client mount and provide a root `errorComponent` that reports errors via `Sentry.captureException(error)` with a localized retry UI.
  - `apps/web/vite.config.ts` *(modify)* — Enable `build.sourcemap = "hidden"` when `SENTRY_AUTH_TOKEN` is set and append `sentryVitePlugin({ org, project, authToken, release })` conditionally so builds without `SENTRY_AUTH_TOKEN` never fail or hit the network.
  - `scripts/check-worker-size.mjs` *(new)* — Measures gzipped size of built Worker output (`apps/web/dist/server` or wrangler dry-run bundle) and fails if `>= 3 * 1024 * 1024` bytes (3 MB).
- **Neon PostgreSQL & Drizzle (`packages/db/` & `docs/operations/`):**
  - `packages/db/package.json` *(modify)* — Add `"db:check": "drizzle-kit check"` and `"db:migrate:prod": "node ./scripts/migrate-prod.mjs"` (or inline guard requiring `DATABASE_URL_UNPOOLED` before running `drizzle-kit migrate`).
  - `.env.example` *(modify)* — Document `SENTRY_DSN`, `SENTRY_DSN_WEB`, `VITE_SENTRY_DSN`, `SENTRY_AUTH_TOKEN`, `SENTRY_ORG`, `SENTRY_PROJECT_WEB`, `SENTRY_PROJECT_SERVER`, `FLY_SERVER_URL`.
  - `turbo.json` *(modify)* — Add `SENTRY_AUTH_TOKEN`, `SENTRY_ORG`, `SENTRY_PROJECT_WEB`, `SENTRY_RELEASE` to `build.env` so Turborepo cache keys stay accurate.
  - `docs/operations/deployment.md` *(new)* — Concise production runbook covering secret tables (Fly.io, Cloudflare Workers, GitHub Actions), initial provisioning commands, Drizzle migration workflow, maintenance drain usage, and rollback steps.
- **Playwright E2E & GitHub Actions (root & `.github/workflows/`):**
  - `package.json` *(modify)* — Add `@playwright/test` devDependency and `"test:e2e": "playwright test"` script.
  - `playwright.config.ts` *(new)* — Chromium-only project, `webServer` entries starting `apps/server` (port `2567`) and `apps/web` (port `3000`), retries `1` in CI, `trace: "on-first-retry"`, `screenshot: "only-on-failure"`.
  - `e2e/landing-i18n.spec.ts` *(new)* — Verifies landing render, `/my` ↔ `/en` locale switching, and core navigation links.
  - `e2e/play-ai.spec.ts` *(new)* — Verifies navigating to Play vs AI, completing setup (preset/random), making a legal Sittuyin move, and observing the AI reply.
  - `e2e/online-match.spec.ts` *(new)* — Opens two isolated browser contexts (guest players), creates a private/open online room on `apps/server`, joins from the second tab, verifies live Colyseus state sync across both tabs during setup/play.
  - `.github/workflows/ci.yml` *(new)* — Automated PR & `main` CI pipeline.
  - `.github/workflows/deploy.yml` *(new)* — Manual `workflow_dispatch` & `v*` tag production CD pipeline.

### Interface Surface (CLI Scripts, Endpoints & Workflows)
- **`GET /health` (`apps/server`, existing, consumed by Fly.io & drain script):**
  - Response `200`: `{ ok: true, service: "sittuyin-server", engine, boardSize, maintenanceLocked: boolean, activeRooms: number }`.
- **`POST /admin/maintenance` (`apps/server`, existing, consumed by drain script):**
  - Auth: `Authorization: Basic base64("admin:" + MONITOR_AUTH_SECRET)`.
  - Body: `{ locked: boolean, reason?: string }`.
  - Response `200`: `{ ok: true, maintenanceLocked: boolean, notifiedRooms: number }`.
- **`scripts/deploy-server-drain.mjs` CLI contract:**
  - Inputs (env or flags): `--url` / `FLY_SERVER_URL`, `--secret` / `MONITOR_AUTH_SECRET`, `--timeout` / `DRAIN_TIMEOUT_S` (default `60`), `--interval` (default `3`), `--reason`, `--unlock` (optional boolean to lift lock).
  - Exit codes: `0` when drained (`activeRooms === 0`) or timeout reached after locking; non-zero on missing config, `401` auth error, or unreachable `/admin/maintenance`.
- **`.github/workflows/deploy.yml` `workflow_dispatch` inputs:**
  - `target`: choice (`all` | `db` | `server` | `web`), default `all`.
  - `drain_timeout_s`: string, default `"60"`.
  - `skip_drain`: boolean, default `false` (emergency override if server is already down).

### Value Sourcing & Key Invariants
- **Server Sentry release & DSN:** sourced from `process.env.SENTRY_RELEASE` (injected at Docker build/deploy from `GITHUB_SHA`) and `process.env.SENTRY_DSN` (Fly.io secret) · invariant: missing `SENTRY_DSN` disables Sentry without throwing.
- **Worker Sentry release & DSN:** sourced from `env.CF_VERSION_METADATA?.id` (Cloudflare Workers `version_metadata` binding) and `env.SENTRY_DSN_WEB` (Wrangler secret) · invariant: missing `SENTRY_DSN_WEB` disables Worker Sentry without throwing.
- **Browser Sentry DSN & source maps:** sourced from `import.meta.env.VITE_SENTRY_DSN` (build-time public var) and `process.env.SENTRY_AUTH_TOKEN` (CI secret) · invariant: source map upload runs only when `SENTRY_AUTH_TOKEN`, `SENTRY_ORG`, and `SENTRY_PROJECT_WEB` are all set.
- **Drain target URL & auth:** sourced from `FLY_SERVER_URL` (GitHub secret/var, e.g. `https://sittuyin-server.fly.dev`) and `MONITOR_AUTH_SECRET` (shared between Fly.io secret and GitHub secret) · invariant: drain script never logs `MONITOR_AUTH_SECRET`.
- **Database migration URL:** sourced strictly from `DATABASE_URL_UNPOOLED` (GitHub secret for Neon direct connection) · invariant: production migration step refuses to run against a pooled `-pooler` URL or fallback localhost default.
- **Worker bundle limit:** sourced from compressed output of `apps/web` Vite/Wrangler build · invariant: fails CI if gzipped Worker bundle `>= 3 MB`.
- **Environment / Secrets Matrix:**
  - **Fly.io (`apps/server` secrets):** `DATABASE_URL`, `MATCH_TICKET_SECRET`, `ALLOWED_ORIGINS`, `MONITOR_AUTH_SECRET`, `SENTRY_DSN`.
  - **Cloudflare Workers (`apps/web` secrets):** `DATABASE_URL`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `MATCH_TICKET_SECRET`, `SENTRY_DSN_WEB`.
  - **Build-time public vars (`apps/web`):** `VITE_GAME_SERVER_URL`, `VITE_SENTRY_DSN`.
  - **GitHub Actions secrets:** `DATABASE_URL_UNPOOLED`, `FLY_API_TOKEN`, `FLY_SERVER_URL`, `MONITOR_AUTH_SECRET`, `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `VITE_GAME_SERVER_URL`, `VITE_SENTRY_DSN`, `SENTRY_AUTH_TOKEN`, `SENTRY_ORG`, `SENTRY_PROJECT_WEB`.

### Security, Validation & Edge Cases
- **Auth & Secrets Hygiene:** Zero secrets committed to `fly.toml`, `wrangler.jsonc`, or `.github/workflows/*.yml`. `MONITOR_AUTH_SECRET` is required in production (`resolveMonitorSecret()` already returns `""` and rejects with `401` in prod if unset). Docker image runs as non-root `node` user.
- **Maintenance Drain Edge Cases:**
  - If `apps/server` is currently unreachable (cold crash / first-ever deploy), `deploy.yml` supports `skip_drain: true` so operators are never locked out of deploying a fix.
  - If `flyctl deploy` fails *after* maintenance lock was enabled, `deploy.yml` runs an `if: failure()` step calling `scripts/deploy-server-drain.mjs --unlock` so the existing live machine resumes accepting matches instead of staying permanently locked.
- **Shutdown Idempotency:** Duplicate `SIGTERM`/`SIGINT` signals share a single in-flight shutdown promise; a hard timeout (`25s`, strictly under Fly.io's `30s` `kill_timeout`) ensures the process exits cleanly even if a DB socket hangs.
- **CI Concurrency & Caching:** Both workflows use `concurrency` groups (`ci-${{ github.ref }}` with `cancel-in-progress: true`; `deploy-production` with `cancel-in-progress: false` so active deploys are never cancelled mid-flight).

## Build Plan
- [x] 1. Wire `@sentry/node` bootstrap (`apps/server/src/instrument.ts`), Express error handler (`apps/server/src/app.config.ts`), and idempotent `SIGTERM`/`SIGINT` graceful shutdown (`apps/server/src/index.ts`) with unit test (`apps/server/test/shutdown.test.ts`). *(satisfies AC-1, AC-5)*
- [x] 2. Add multi-stage `apps/server/Dockerfile`, `.dockerignore`, update `apps/server/fly.toml` (`kill_signal`, `kill_timeout`, `[build]`), and implement `scripts/deploy-server-drain.mjs` + unit tests (`scripts/deploy-server-drain.test.ts`). *(satisfies AC-1, AC-2)*
- [x] 3. Install `@sentry/cloudflare`, `@sentry/react`, `@sentry/vite-plugin` in `apps/web`; wire Worker `withSentry` in `apps/web/src/server.ts`, client Sentry init (`apps/web/src/lib/sentry.client.ts`) + `__root.tsx` error boundary, conditional source maps in `apps/web/vite.config.ts`, production `apps/web/wrangler.jsonc`, `turbo.json` build env, and `scripts/check-worker-size.mjs`. *(satisfies AC-3, AC-5)*
- [x] 4. Add `db:check` and `DATABASE_URL_UNPOOLED` production migration guard in `packages/db`, update `.env.example`, and write `docs/operations/deployment.md`. *(satisfies AC-4, AC-7)*
- [x] 5. Install `@playwright/test`, add `playwright.config.ts`, root `test:e2e` script, and implement `e2e/landing-i18n.spec.ts`, `e2e/play-ai.spec.ts`, and `e2e/online-match.spec.ts`. *(satisfies AC-6)*
- [x] 6. Author `.github/workflows/ci.yml` and `.github/workflows/deploy.yml` with concurrency guards, Postgres service container, drain + unlock-on-failure handling, and post-deploy smoke checks. *(satisfies AC-6, AC-7)*

## Implementation Notes
- Extracted idempotent shutdown logic into `apps/server/src/shutdown.ts` so `apps/server/test/shutdown.test.ts` can test duplicate signals and hard timeout without invoking Colyseus `listen(app)`.
- Invoked `apps/web/src/lib/sentry.client.ts` via `createClientOnlyFn` in `apps/web/src/routes/__root.tsx` so TanStack Start's import-protection plugin excludes `@sentry/react` from the Cloudflare Worker SSR bundle.
- Enabled `observability.logs` and `observability.traces` in `apps/web/wrangler.jsonc`, excluded generated `packages/db/drizzle` and `docs` from Biome formatting checks in `biome.json`, added `MATCH_TICKET_SECRET` and `MONITOR_AUTH_SECRET` to `turbo.json` `globalPassThroughEnv`, and chained `vitest run scripts` into root `pnpm test`.
- Playwright Chromium browser binaries are not pre-installed locally (`~/.cache/ms-playwright` missing); install with `pnpm exec playwright install chromium` before running `pnpm test:e2e` in `/check verify` (verified locally with host Google Chrome).
- During `/check verify`, fixed 2 Playwright spec selectors (`e4 -> e5` opening move; skipped disabled `create-normal-toggle` in private room mode), added a `import.meta.env.DEV`-only guest-cookie fallback in `apps/web/src/server/match-ticket.ts` (`mintMatchJoinTicketFn`) when `DATABASE_URL` is unset, deduplicated in-flight room connections in `apps/web/src/routes/$locale/room.$roomId.tsx` to prevent React 19 StrictMode double-effect from prematurely leaving newly created/joined Colyseus rooms, and switched `apps/server/Dockerfile` from `pnpm deploy --prod --legacy` to `pnpm --filter @sittuyin/server --config.inject-workspace-packages=true deploy --prod /prod/server` so Docker builds use the lockfile without requiring `git` in `node:22-slim`.

## Verification Checklist
### Build & Static Checks
- [x] `pnpm lint` (Biome) passes cleanly across the entire monorepo including new scripts, E2E specs, and configs.
- [x] `pnpm typecheck` passes cleanly across all workspaces.
- [x] `pnpm build` passes cleanly with `SENTRY_AUTH_TOKEN` unset (local build does not fail or attempt Sentry upload).
- [x] `pnpm test` passes all Vitest unit and integration tests including `apps/server/test/shutdown.test.ts` and `scripts/deploy-server-drain.test.ts`.

### System Integration & Wiring
- [x] `apps/server/src/index.ts` imports `./instrument.js` first, attaches `SIGTERM`/`SIGINT` handlers, and `apps/server/src/app.config.ts` registers `Sentry.setupExpressErrorHandler(app)`.
- [x] `apps/web/src/server.ts` exports `Sentry.withSentry(...)` wrapping Paraglide + TanStack Start `handler.fetch`, and `apps/web/wrangler.jsonc` declares `observability` and `CF_VERSION_METADATA`.
- [x] `turbo.json` includes Sentry build env vars and `.env.example` + `docs/operations/deployment.md` match every env var read in code and workflows.

### Functional & Acceptance Checks
- [x] **AC-1:** `docker build -f apps/server/Dockerfile .` succeeds; starting the container responds `200 OK` on `GET /health` with `maintenanceLocked: false`, and sending `SIGTERM` exits `0` after invoking room shutdown.
- [x] **AC-2:** `scripts/deploy-server-drain.mjs` locks `/admin/maintenance`, exits `0` early when `activeRooms === 0`, respects `--timeout` when rooms remain active, and `--unlock` restores `maintenanceLocked: false`.
- [x] **AC-3:** `node scripts/check-worker-size.mjs` passes and confirms compressed `apps/web` Worker bundle is `< 3 MB`.
- [x] **AC-4:** `pnpm --filter @sittuyin/db db:check` passes, `db:migrate` applies cleanly to a fresh PostgreSQL instance, and `db:migrate:prod` fails fast when `DATABASE_URL_UNPOOLED` is unset or pooled.
- [x] **AC-5:** Both `apps/server` and `apps/web` start and serve requests cleanly with Sentry DSNs unset, and initialize Sentry without runtime errors when dummy DSNs are provided.
- [x] **AC-6:** `pnpm test:e2e` passes all 3 Chromium Playwright specs (`landing-i18n`, `play-ai`, `online-match`) against live local `apps/web` + `apps/server`.
- [x] **AC-7:** `.github/workflows/ci.yml` and `.github/workflows/deploy.yml` are valid GitHub Actions YAML with correct job dependencies, secret references, `workflow_dispatch` inputs, and failure unlock step.
