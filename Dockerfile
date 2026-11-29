# Multi-stage Dockerfile for TokenToll AI Gateway & Console

FROM oven/bun:1-alpine AS base
WORKDIR /app

# --- Dependency Installation ---
FROM base AS deps
COPY package.json bun.lock tsconfig.json tsconfig.build.json ./
COPY console/package.json console/bun.lock ./console/
RUN bun install --frozen-lockfile
RUN cd console && bun install --frozen-lockfile

# --- Gateway Builder ---
FROM deps AS builder
COPY src ./src
COPY scripts ./scripts
RUN bun run build
COPY console ./console
RUN mkdir -p console/public
RUN cd console && bun run build

# --- Gateway Production Runner ---
FROM base AS gateway
ENV NODE_ENV=production
COPY --from=deps /app/node_modules ./node_modules
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/src ./src
COPY --from=builder /app/dist ./dist

EXPOSE 3000
CMD ["bun", "src/server.ts"]

# --- Console Production Runner ---
FROM base AS console
ENV NODE_ENV=production
WORKDIR /app/console
COPY --from=deps /app/console/node_modules ./node_modules
COPY --from=builder /app/console/.next ./.next
COPY --from=builder /app/console/package.json ./package.json
COPY --from=builder /app/console/public ./public

EXPOSE 3001
CMD ["bun", "run", "start"]
