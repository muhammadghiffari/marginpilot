# Public simulation demo. It needs no key, no wallet and no network access.
FROM node:22-alpine AS base
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/core/package.json packages/core/
COPY apps/agent/package.json apps/agent/
COPY apps/web/package.json apps/web/
COPY eval/package.json eval/

FROM base AS web
RUN pnpm install --frozen-lockfile --filter "@marginpilot/web..."
COPY packages/core packages/core
COPY apps/web apps/web
RUN pnpm --filter @marginpilot/web build

FROM base
RUN pnpm install --frozen-lockfile --prod --filter "@marginpilot/agent..."
COPY packages/core packages/core
COPY apps/agent apps/agent
COPY --from=web /app/apps/web/dist apps/web/dist
ENV NODE_ENV=production CHAIN_MODE=simulated DEMO_MODE=true HOST=0.0.0.0 PORT=8080
USER node
EXPOSE 8080
WORKDIR /app/apps/agent
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s \
  CMD ["node", "-e", "fetch('http://127.0.0.1:8080/api/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "--import", "tsx", "src/server.ts"]
