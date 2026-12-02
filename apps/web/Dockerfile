# Standalone Web lockfile. Build from repository root.
FROM node:22-alpine AS build
WORKDIR /web
ENV NUXT_TELEMETRY_DISABLED=1
COPY apps/web/package.json apps/web/package-lock.json ./
RUN npm ci --workspaces=false --no-audit --no-fund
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
