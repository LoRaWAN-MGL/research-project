# Build stage: full dependencies, compile TypeScript.
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build

# Runtime stage: production dependencies, compiled code and SQL migrations only.
FROM node:22-slim
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY drizzle ./drizzle

# Raw NDJSON logs go here; mount a volume so they survive container replacement.
RUN mkdir -p /app/data/raw && chown -R node:node /app/data
ENV RAW_DIR=/app/data/raw
USER node

# Applies pending migrations, then runs the MQTT listener and periodic backfill.
CMD ["node", "dist/cli.js", "serve"]
