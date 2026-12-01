FROM node:22-slim AS builder

ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"

RUN corepack enable && corepack prepare pnpm@12.15.0 --activate

WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml turbo.json tsconfig.base.json ./
COPY apps/server/package.json ./apps/server/package.json
COPY apps/web/package.json ./apps/web/package.json
COPY packages/db/package.json ./packages/db/package.json
COPY packages/shared/package.json ./packages/shared/package.json
COPY packages/sittuyin-ai/package.json ./packages/sittuyin-ai/package.json
COPY packages/sittuyin-engine/package.json ./packages/sittuyin-engine/package.json

RUN pnpm install --frozen-lockfile --filter @sittuyin/server...

COPY packages/db ./packages/db
COPY packages/shared ./packages/shared
COPY packages/sittuyin-engine ./packages/sittuyin-engine
COPY apps/server ./apps/server

RUN pnpm --filter @sittuyin/server... build
RUN pnpm --filter @sittuyin/server --config.inject-workspace-packages=true deploy --prod /prod/server

FROM node:22-slim AS runtime

WORKDIR /app

ARG SENTRY_RELEASE
ENV NODE_ENV=production
ENV PORT=2567
ENV SENTRY_RELEASE=${SENTRY_RELEASE}

COPY --from=builder --chown=node:node /prod/server ./

USER node

EXPOSE 2567

CMD ["node", "build/index.js"]
