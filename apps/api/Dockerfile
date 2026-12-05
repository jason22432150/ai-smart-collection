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
RUN npm run build --workspace @smart-collection/api \
 && cp apps/api/src/url.cjs apps/api/dist/url.cjs \
 && cp apps/api/src/demo-policy.cjs apps/api/dist/demo-policy.cjs \
 && cp apps/api/src/auth-private-config.cjs apps/api/dist/auth-private-config.cjs \
 && cp apps/api/src/auth-runtime-db.cjs apps/api/dist/auth-runtime-db.cjs \
 && cp apps/api/src/auth-private-gateway.cjs apps/api/dist/auth-private-gateway.cjs \
 && cp apps/api/src/auth-session.cjs apps/api/dist/auth-session.cjs \
 && cp apps/api/src/auth-email-verification.cjs apps/api/dist/auth-email-verification.cjs \
 && cp apps/api/src/auth-email-password.cjs apps/api/dist/auth-email-password.cjs \
 && cp apps/api/src/auth-password-reset.cjs apps/api/dist/auth-password-reset.cjs \
 && cp apps/api/src/auth-password-change.cjs apps/api/dist/auth-password-change.cjs \
 && cp apps/api/src/auth-rate-limit.cjs apps/api/dist/auth-rate-limit.cjs \
 && cp apps/api/src/auth-redis-adapter.cjs apps/api/dist/auth-redis-adapter.cjs \
 && cp apps/api/src/auth-mailer.cjs apps/api/dist/auth-mailer.cjs \
 && cp apps/api/src/auth-mail-queue.cjs apps/api/dist/auth-mail-queue.cjs \
 && cp apps/api/src/auth-password-policy.cjs apps/api/dist/auth-password-policy.cjs \
 && cp apps/api/src/auth-password-blocklist.cjs apps/api/dist/auth-password-blocklist.cjs \
 && cp apps/api/src/auth-email-login.cjs apps/api/dist/auth-email-login.cjs \
 && cp apps/api/src/auth-access-token.cjs apps/api/dist/auth-access-token.cjs \
 && cp apps/api/src/auth-session-manager.cjs apps/api/dist/auth-session-manager.cjs \
 && cp apps/api/src/auth-security-events.cjs apps/api/dist/auth-security-events.cjs \
 && cp apps/api/src/auth-retention.cjs apps/api/dist/auth-retention.cjs \
 && cp apps/api/src/auth-oidc-attempt.cjs apps/api/dist/auth-oidc-attempt.cjs \
 && cp apps/api/src/auth-google-oidc.cjs apps/api/dist/auth-google-oidc.cjs \
 && cp apps/api/src/auth-oidc-login.cjs apps/api/dist/auth-oidc-login.cjs \
 && cp apps/api/src/auth-invitations.cjs apps/api/dist/auth-invitations.cjs \
 && cp apps/api/src/auth-invited-email.cjs apps/api/dist/auth-invited-email.cjs \
 && cp apps/api/src/auth-admission.cjs apps/api/dist/auth-admission.cjs \
 && cp apps/api/src/auth-operator.cjs apps/api/dist/auth-operator.cjs \
 && cp apps/api/src/auth-reauth.cjs apps/api/dist/auth-reauth.cjs \
 && cp apps/api/src/auth-google-link.cjs apps/api/dist/auth-google-link.cjs \
 && cp apps/api/src/auth-email-link.cjs apps/api/dist/auth-email-link.cjs \
 && cp apps/api/src/auth-unlink.cjs apps/api/dist/auth-unlink.cjs \
 && cp apps/api/src/auth-ephemeral-retention.cjs apps/api/dist/auth-ephemeral-retention.cjs \
 && cp apps/api/src/auth-eligibility.cjs apps/api/dist/auth-eligibility.cjs \
 && cp apps/api/src/source-runtime.cjs apps/api/dist/source-runtime.cjs \
 && cp apps/api/src/source-capture-queue.cjs apps/api/dist/source-capture-queue.cjs \
 && cp apps/api/src/source-private-queries.cjs apps/api/dist/source-private-queries.cjs \
 && cp apps/api/src/source-ai-analysis.cjs apps/api/dist/source-ai-analysis.cjs \
 && cp apps/api/src/source-ai-local-provider.cjs apps/api/dist/source-ai-local-provider.cjs \
 && cp apps/api/src/source-ai-tls-transport.cjs apps/api/dist/source-ai-tls-transport.cjs \
 && cp apps/api/src/source-ai-job-worker.cjs apps/api/dist/source-ai-job-worker.cjs \
 && cp apps/api/src/source-ai-job-scheduler.cjs apps/api/dist/source-ai-job-scheduler.cjs \
 && cp apps/api/src/source-ai-job-runner.cjs apps/api/dist/source-ai-job-runner.cjs \
 && cp apps/api/src/source-review-worker.cjs apps/api/dist/source-review-worker.cjs \
 && cp apps/api/src/source-review-runner.cjs apps/api/dist/source-review-runner.cjs \
 && cp apps/api/src/source-read-evidence.cjs apps/api/dist/source-read-evidence.cjs \
 && cp apps/api/src/source-read-evidence-admin.cjs apps/api/dist/source-read-evidence-admin.cjs \
 && cp apps/api/src/source-fetch-lease.cjs apps/api/dist/source-fetch-lease.cjs \
 && cp apps/api/src/source-egress-validation.cjs apps/api/dist/source-egress-validation.cjs \
 && cp apps/api/src/source-egress-ipc.cjs apps/api/dist/source-egress-ipc.cjs \
 && cp apps/api/src/source-egress-broker.cjs apps/api/dist/source-egress-broker.cjs \
 && cp apps/api/src/source-capture-grant.cjs apps/api/dist/source-capture-grant.cjs \
 && cp apps/api/src/source-resolver.cjs apps/api/dist/source-resolver.cjs \
 && cp apps/api/src/source-https.cjs apps/api/dist/source-https.cjs \
 && cp apps/api/src/source-tls.cjs apps/api/dist/source-tls.cjs \
 && cp apps/api/src/source-article.cjs apps/api/dist/source-article.cjs \
 && cp apps/api/src/source-web-capture.cjs apps/api/dist/source-web-capture.cjs \
 && cp apps/api/src/source-snapshot-retention.cjs apps/api/dist/source-snapshot-retention.cjs \
 && cp apps/api/src/source-snapshot-maintenance.cjs apps/api/dist/source-snapshot-maintenance.cjs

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
