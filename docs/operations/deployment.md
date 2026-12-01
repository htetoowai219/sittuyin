# Sittuyin Production Deployment & Operations Runbook

This runbook covers provisioning, secrets management, database migrations, maintenance drains, and rollbacks for Sittuyin's split-runtime production architecture:

- **Web & Edge Auth (`apps/web`):** Cloudflare Workers (`sittuyin-web`, TanStack Start + `@cloudflare/vite-plugin`, compressed bundle `< 3 MB`).
- **Realtime Game Server (`apps/server`):** Fly.io Singapore (`sin`, `sittuyin-server`, Node 22 multi-stage Docker, Colyseus 0.18, `min_machines_running = 1`).
- **Database (`packages/db`):** Neon PostgreSQL (`ap-southeast-1`, pooled runtime connections + unpooled direct migrations).
- **Observability:** Dual Sentry projects (`sittuyin-web` for Worker + Browser, `sittuyin-server` for Fly.io Node) + Cloudflare Workers Logs & Traces.

---

## 1. Secrets & Environment Matrix

Zero secrets are committed to `apps/server/fly.toml`, `apps/web/wrangler.jsonc`, or `.github/workflows/*.yml`.

### Fly.io Secrets (`apps/server` — `sittuyin-server`)
| Secret | Purpose |
| --- | --- |
| `DATABASE_URL` | Neon pooled connection string for `pg.Pool` match persistence |
| `MATCH_TICKET_SECRET` | Shared HS256 JWT secret (min 32 random bytes, matches `apps/web`) |
| `ALLOWED_ORIGINS` | Comma-separated web origins (e.g. `https://sittuyin.com,https://www.sittuyin.com`) |
| `MONITOR_AUTH_SECRET` | HTTP Basic Auth password (`admin:<secret>`) for `/monitor` and `POST /admin/maintenance` |
| `SENTRY_DSN` | Sentry DSN for `sittuyin-server` project (optional; unset disables Sentry) |

### Cloudflare Workers Secrets & Build Vars (`apps/web` — `sittuyin-web`)
| Variable | Type | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | Wrangler secret | Neon pooled HTTP/WebSocket URL for `@neondatabase/serverless` |
| `BETTER_AUTH_SECRET` | Wrangler secret | Better Auth session signing key (min 32 random bytes) |
| `BETTER_AUTH_URL` | Wrangler secret | Canonical public web origin (e.g. `https://sittuyin.com`) |
| `GOOGLE_CLIENT_ID` | Wrangler secret | Google OAuth client ID |
| `GOOGLE_CLIENT_SECRET` | Wrangler secret | Google OAuth client secret |
| `MATCH_TICKET_SECRET` | Wrangler secret | Shared HS256 JWT secret (matches `apps/server`) |
| `SENTRY_DSN_WEB` | Wrangler secret | Sentry DSN for `sittuyin-web` Worker runtime |
| `VITE_GAME_SERVER_URL` | Build-time public var | Public `https://` URL of `sittuyin-server` (e.g. `https://sittuyin-server.fly.dev`) |
| `VITE_SENTRY_DSN` | Build-time public var | Public Sentry DSN for `sittuyin-web` browser bundle |

### GitHub Actions Repository Secrets
| Secret | Used By |
| --- | --- |
| `DATABASE_URL_UNPOOLED` | `migrate-db` job (`db:migrate:prod`) |
| `FLY_API_TOKEN` | `deploy-server` job (`flyctl deploy`) |
| `FLY_SERVER_URL` | `deploy-server` drain & `/health` verification |
| `MONITOR_AUTH_SECRET` | `deploy-server` maintenance lock / unlock |
| `CLOUDFLARE_API_TOKEN` | `deploy-web` job (`wrangler deploy`) |
| `CLOUDFLARE_ACCOUNT_ID` | `deploy-web` job |
| `VITE_GAME_SERVER_URL` | `deploy-web` Vite build |
| `VITE_SENTRY_DSN` | `deploy-web` Vite build (optional) |
| `SENTRY_AUTH_TOKEN` | `deploy-web` hidden source map upload (optional) |
| `SENTRY_ORG` | `deploy-web` Sentry org slug (optional) |
| `SENTRY_PROJECT_WEB` | `deploy-web` Sentry project slug (default `sittuyin-web`) |
| `WEB_PRODUCTION_URL` | `deploy-web` post-deploy HTTP 200 smoke check (optional) |

---

## 2. Initial Provisioning

### Fly.io (`apps/server`)
```bash
flyctl auth login
flyctl apps create sittuyin-server --org personal
flyctl secrets set -a sittuyin-server \
  DATABASE_URL="postgresql://..." \
  MATCH_TICKET_SECRET="$(openssl rand -hex 32)" \
  ALLOWED_ORIGINS="https://sittuyin.com" \
  MONITOR_AUTH_SECRET="$(openssl rand -hex 24)" \
  SENTRY_DSN="https://..."
```

### Cloudflare Workers (`apps/web`)
```bash
cd apps/web
pnpm exec wrangler login
pnpm exec wrangler secret put DATABASE_URL
pnpm exec wrangler secret put BETTER_AUTH_SECRET
pnpm exec wrangler secret put BETTER_AUTH_URL
pnpm exec wrangler secret put GOOGLE_CLIENT_ID
pnpm exec wrangler secret put GOOGLE_CLIENT_SECRET
pnpm exec wrangler secret put MATCH_TICKET_SECRET
pnpm exec wrangler secret put SENTRY_DSN_WEB
```

---

## 3. Neon Drizzle Migration Workflow

1. Generate migrations locally after schema edits:
   ```bash
   pnpm --filter @sittuyin/db db:generate
   ```
2. Verify migration integrity / drift (also runs automatically in CI):
   ```bash
   pnpm --filter @sittuyin/db db:check
   ```
3. Apply migrations to production using the **direct (unpooled)** Neon URL:
   ```bash
   DATABASE_URL_UNPOOLED="postgresql://..." pnpm --filter @sittuyin/db db:migrate:prod
   ```
   `db:migrate:prod` fails fast if `DATABASE_URL_UNPOOLED` is unset, targets a `-pooler` hostname, or targets `localhost`.

---

## 4. Production Release & Pre-Deploy Maintenance Drain

Production deploys are triggered manually via **GitHub Actions → Deploy Production (`workflow_dispatch`)** or automatically when pushing a `v*` release tag (e.g. `git tag v1.0.0 && git push origin v1.0.0`).

Workflow inputs:
- `target`: `all` | `db` | `server` | `web`
- `drain_timeout_s`: seconds to wait for active rooms to finish (default `60`)
- `skip_drain`: set `true` only for cold-start / first deploy when the server is unreachable

### Manual Drain CLI
```bash
# Lock matchmaking, notify active rooms, and wait up to 60s for activeRooms === 0
node scripts/deploy-server-drain.mjs \
  --url https://sittuyin-server.fly.dev \
  --secret "$MONITOR_AUTH_SECRET" \
  --timeout 60

# Emergency unlock if a deploy is aborted before rollout
node scripts/deploy-server-drain.mjs \
  --url https://sittuyin-server.fly.dev \
  --secret "$MONITOR_AUTH_SECRET" \
  --unlock
```

During `flyctl deploy`, Fly.io sends `SIGTERM` with `kill_timeout = "30s"`. Any remaining rooms are closed cleanly via `CloseCode.SERVER_SHUTDOWN` with zero rating penalty, the `pg.Pool` closes, and Sentry flushes within 2 seconds.

---

## 5. Rollback Procedures

- **Fly.io Server (`sittuyin-server`):**
  ```bash
  flyctl releases -a sittuyin-server
  flyctl deploy --config apps/server/fly.toml --image <previous-image-ref>
  ```
- **Cloudflare Workers (`sittuyin-web`):**
  ```bash
  cd apps/web
  pnpm exec wrangler deployments list
  pnpm exec wrangler rollback
  ```
- **Neon PostgreSQL (`packages/db`):**
  Drizzle migrations are forward-only in production. For schema regressions, author and apply a forward corrective migration or use Neon Point-in-Time Restore (PITR) via the Neon Console.
