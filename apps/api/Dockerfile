# Build exclusively from the committed workspace lockfile.
# Context must be the repository root (see infra/compose.yaml and CI).
FROM node:22-alpine AS build
WORKDIR /workspace
COPY package.json package-lock.json ./
COPY apps/api/package.json ./apps/api/package.json
COPY apps/mobile/package.json ./apps/mobile/package.json
# Fresh per-attempt cache, bounded retries for transient registry/cache errors.
RUN set -eu; \
    for attempt in 1 2; do \
      cache="$(mktemp -d)"; \
      if npm ci --workspace @smart-collection/api --include-workspace-root --no-audit --no-fund --cache "$cache" --fetch-retries=2 --fetch-timeout=120000 --fetch-retry-mintimeout=1000 --fetch-retry-maxtimeout=10000; then \
        rm -rf "$cache"; exit 0; \
      fi; \
      rm -rf "$cache"; \
      echo "Locked dependency installation failed (attempt $attempt)" >&2; \
    done; exit 1
COPY apps/api/tsconfig.json apps/api/tsconfig.build.json ./apps/api/
COPY apps/api/src ./apps/api/src
# Same runtime assets and fail-closed entry-point check as a local build.
RUN npm run build --workspace @smart-collection/api

FROM node:22-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /workspace
COPY package.json package-lock.json ./
COPY apps/api/package.json ./apps/api/package.json
COPY apps/mobile/package.json ./apps/mobile/package.json
# Fresh per-attempt cache, bounded retries for transient registry/cache errors.
RUN set -eu; \
    for attempt in 1 2; do \
      cache="$(mktemp -d)"; \
      if npm ci --workspace @smart-collection/api --include-workspace-root --omit=dev --no-audit --no-fund --cache "$cache" --fetch-retries=2 --fetch-timeout=120000 --fetch-retry-mintimeout=1000 --fetch-retry-maxtimeout=10000; then \
        rm -rf "$cache"; exit 0; \
      fi; \
      rm -rf "$cache"; \
      echo "Locked dependency installation failed (attempt $attempt)" >&2; \
    done; exit 1
COPY --from=build /workspace/apps/api/dist ./apps/api/dist
USER node
EXPOSE 3000
CMD ["node", "apps/api/dist/main.js"]
