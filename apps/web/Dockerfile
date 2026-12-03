# Standalone Web lockfile. Build from repository root.
FROM node:22-alpine AS build
WORKDIR /web
ENV NUXT_TELEMETRY_DISABLED=1
COPY apps/web/package.json apps/web/package-lock.json ./
# Fresh per-attempt cache, bounded retries for transient registry/cache errors.
RUN set -eu; \
    for attempt in 1 2; do \
      cache="$(mktemp -d)"; \
      if npm ci --workspaces=false --no-audit --no-fund --cache "$cache" --fetch-retries=2 --fetch-timeout=120000 --fetch-retry-mintimeout=1000 --fetch-retry-maxtimeout=10000; then \
        rm -rf "$cache"; exit 0; \
      fi; \
      rm -rf "$cache"; \
      echo "Locked dependency installation failed (attempt $attempt)" >&2; \
    done; exit 1
COPY apps/web/nuxt.config.ts ./
COPY apps/web/app ./app
COPY apps/web/server ./server
RUN npm run build --workspaces=false

FROM node:22-alpine AS runtime
WORKDIR /web
ENV NODE_ENV=production NITRO_HOST=0.0.0.0 NITRO_PORT=3000 WEB_AUTH_PREVIEW=false WEB_GOOGLE_PREVIEW=false
COPY --from=build /web/.output ./.output
USER node
EXPOSE 3000
CMD ["node", ".output/server/index.mjs"]
