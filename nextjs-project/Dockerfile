FROM node:24.23.0-alpine AS build-base

RUN apk add --no-cache libc6-compat python3 make g++

FROM node:24.23.0-alpine AS runtime-base

RUN apk add --no-cache libc6-compat

# --- Build stage ---
FROM build-base AS builder

WORKDIR /app

COPY package.json package-lock.json* ./
COPY prisma ./prisma
COPY prisma.config.ts ./
ENV DATABASE_URL="postgresql://build:build@localhost:5432/build"
RUN --mount=type=cache,target=/root/.npm npm ci

COPY . .
RUN npx prisma generate
ENV NEXT_TELEMETRY_DISABLED=1
# NEXT_PUBLIC_* встраиваются в клиентский бандл при сборке (нужны для карты СДЭК и контактов)
ARG NEXT_PUBLIC_YANDEX_MAPS_API_KEY
ENV NEXT_PUBLIC_YANDEX_MAPS_API_KEY=$NEXT_PUBLIC_YANDEX_MAPS_API_KEY
# Timeweb CDN (Inner-CDN) для /_next/static и /uploads; пусто — всё с origin. См. docs/DEPLOY.md
ARG NEXT_PUBLIC_CDN_URL
ENV NEXT_PUBLIC_CDN_URL=$NEXT_PUBLIC_CDN_URL
RUN npm run build

# Bundle the two workers without installing Next.js or building the website.
# build-bot.mjs leaves third-party modules external; bot-deps provides them.
FROM runtime-base AS bot-builder

WORKDIR /app
COPY deploy/runtime/bot-build.package.json ./package.json
COPY deploy/runtime/bot-build.package-lock.json ./package-lock.json
RUN --mount=type=cache,target=/root/.npm npm ci --ignore-scripts --no-audit --no-fund
COPY tsconfig.json ./
COPY scripts/build-bot.mjs scripts/telegram-bot.ts scripts/max-bot.ts ./scripts/
COPY src/bot ./src/bot
COPY src/lib ./src/lib
RUN --network=none npm run build:bot

# --- One-off ops scripts (backfills/migrations under scripts/*.ts) ---
# Reuses the builder stage's full source + devDependencies (ts-node included),
# so this stays in sync with the app's own code instead of duplicating logic.
# Usage: docker compose run --rm script-runner scripts/<name>.ts --dry-run
FROM builder AS script-runner

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1

ENTRYPOINT ["npx", "ts-node"]

FROM build-base AS prod-deps

WORKDIR /app

COPY package.json package-lock.json* ./
COPY prisma ./prisma
COPY prisma.config.ts ./
ENV DATABASE_URL="postgresql://build:build@localhost:5432/build"
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev --ignore-scripts \
  && npx prisma generate

FROM runtime-base AS prisma-base

RUN apk add --no-cache openssl

FROM prisma-base AS migrator-deps

WORKDIR /app

COPY deploy/runtime/migrator.package.json ./package.json
COPY deploy/runtime/migrator.package-lock.json ./package-lock.json
# Prisma CLI fetches the native schema engine on first use. Include it even
# when install scripts are disabled, so deploy/status can run offline.
ENV CHECKPOINT_DISABLE=1
RUN --mount=type=cache,target=/root/.npm --mount=type=cache,target=/root/.cache/prisma \
    npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
    && ./node_modules/.bin/prisma --version \
    && test -x ./node_modules/@prisma/engines/schema-engine-*

FROM migrator-deps AS migrator

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV npm_config_offline=true

COPY prisma.config.ts ./
COPY prisma/schema.prisma ./prisma/schema.prisma
COPY prisma/migrations ./prisma/migrations
RUN --network=none DATABASE_URL="postgresql://build:build@localhost:5432/build" \
    ./node_modules/.bin/prisma validate

CMD ["npx", "prisma", "migrate", "deploy"]

FROM prisma-base AS bot-deps

WORKDIR /app

COPY deploy/runtime/bot.package.json ./package.json
COPY deploy/runtime/bot.package-lock.json ./package-lock.json
COPY prisma ./prisma
COPY prisma.config.ts ./
ENV DATABASE_URL="postgresql://build:build@localhost:5432/build"
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev --ignore-scripts \
  && npx prisma generate

# --- Production stage (образ для web app) ---
FROM runtime-base AS runner

WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1

RUN addgroup --system --gid 1001 nodejs
RUN adduser --system --uid 1001 nextjs

# Артефакты сборки Next.js (standalone)
# В режиме `output: 'standalone'` достаточно:
# - `.next/standalone` (сервер и минимальный набор файлов)
# - `.next/static` (статические чанки)
# Важно: standalone-сервер `process.chdir(__dirname)` в `.next/standalone`,
# поэтому статика должна лежать по пути `.next/standalone/.next/static`.
# Аналогично `public/` (картинки `/images/...`, favicon и т.д.) должен быть доступен как
# `.next/standalone/public`, иначе запросы к статике из `public/` вернут 404.
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./.next/standalone
COPY --from=builder --chown=nextjs:nodejs /app/node_modules/geoip-lite ./.next/standalone/node_modules/geoip-lite
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static
COPY --from=builder --chown=nextjs:nodejs /app/public ./public
RUN mkdir -p ./.next/standalone/.next \
  && ln -s ../../static ./.next/standalone/.next/static \
  && ln -s ../../public ./.next/standalone/public

COPY docker-entrypoint.sh /docker-entrypoint.sh
RUN chmod +x /docker-entrypoint.sh

USER nextjs

EXPOSE 3000
ENV PORT=3000
ENV HOSTNAME="0.0.0.0"

ENTRYPOINT ["/docker-entrypoint.sh"]
# Запуск standalone-сервера вместо `next start`, чтобы не требовать весь `.next`.
CMD ["node", ".next/standalone/server.js"]

# --- Production stage (lightweight image for bot runners only) ---
FROM runtime-base AS bot-runner

WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1

RUN addgroup --system --gid 1001 nodejs
RUN adduser --system --uid 1001 nextjs

COPY --from=bot-deps --chown=nextjs:nodejs /app/package.json ./package.json
COPY --from=bot-deps --chown=nextjs:nodejs /app/prisma ./prisma
COPY --from=bot-deps --chown=nextjs:nodejs /app/prisma.config.ts ./
COPY --from=bot-deps --chown=nextjs:nodejs /app/node_modules ./node_modules
COPY --from=bot-builder --chown=nextjs:nodejs /app/dist-bot ./dist-bot

USER nextjs

CMD ["node", "dist-bot/telegram-bot.js"]
