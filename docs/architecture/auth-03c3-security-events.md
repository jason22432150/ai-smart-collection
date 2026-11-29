# AUTH-03c3 — Minimal security audit (internal)

Migration 006 adds eight closed event types, UUID owner/family identifiers, and server timestamp. No arbitrary metadata, raw token, token hash, email, password, IP, user agent, or private content. Account deletion cascades to events; retention and deletion policy beyond account removal is pending. Event family IDs intentionally have no session FK so later cleanup cannot erase historical evidence.

Email credential acceptance/session issuance, refresh rotation, recognized invalid refresh, explicit refresh family revocation, actual remote device revocation, current/all logout and completed password reset are written in the same transaction as their state change. Unknown tokens, failed login, rate-limit rejects and no-op remote revokes do not generate per-account events. REFRESH_REJECTED includes expired/locked/revoked refresh, not necessarily proven theft. EMAIL_LOGIN describes committed session issuance, not confirmed delivery of JWT. No public listing API yet.

Atomicity means audit INSERT failure aborts the corresponding state mutation: no false success, no phantom event. In particular a failed revocation transaction may leave the session live, so API callers must not report successful remote logout; availability/monitoring and a secure independent emergency-revocation strategy remain deployment gates. Audit storage is not yet tamper-evident or isolated by DB role. Add retention, failed-auth aggregate monitoring and operator alerting before production. CI covers real transactions, rollback, replay evidence, owner isolation, SQL constraints, sensitive-data exclusion, account cascade and migration persistence.

The one-time branch pruning script and write-permission CI job have been removed after confirming the remote contains exactly main and one development branch.

## Replay revocation safety follow-up

Recognized rejected refresh tokens revoke their family before a savepoint-protected audit insert. If the insert fails (including SQL transaction-aborting errors), roll back only the audit savepoint and commit revocation, then emit a fixed sanitized warning AUTH_AUDIT_UNAVAILABLE. The rejection remains generic. Successful issuance and rotation still require atomic audit. If the transaction/connection itself cannot commit, revocation cannot be guaranteed; the request fails and no new token is returned. Audit loss must be monitored; do not log tokens or raw errors.
