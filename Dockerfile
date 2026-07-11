# syntax=docker/dockerfile:1.7

# ── deps stage ──────────────────────────────────────────────────────────────
FROM node:20-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

# ── build stage ────────────────────────────────────────────────────────────
FROM node:20-alpine AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json package-lock.json tsconfig.json ./
COPY src ./src
RUN npx tsc

# ── prod deps ──────────────────────────────────────────────────────────────
FROM node:20-alpine AS proddeps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

# ── runtime ────────────────────────────────────────────────────────────────
FROM node:20-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY --from=proddeps /app/node_modules ./node_modules
COPY --from=build   /app/build ./build
COPY package.json ./

# Drop root; media volume must be writable by the mcp user.
RUN addgroup -S mcp && adduser -S mcp -G mcp \
 && mkdir -p /data/media && chown -R mcp:mcp /app /data/media
USER mcp

EXPOSE 8000
CMD ["node", "build/http-server.js"]
