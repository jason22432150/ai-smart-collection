# PRIVATE-02 — Local operator CLI

For a small private installation, trusted host/Docker access is the admin boundary, not a public admin API or app role. No separate administrator password or bootstrap account. Anyone with Docker or database access is already privileged; AUTH_OPERATOR_LOCAL=1 is an accidental-execution guard, NOT authentication. Do not grant shell/Docker access to app users.

From repository root after starting the migrated Compose stack, use:

```sh
docker compose --env-file .env -f infra/compose.yaml exec -e AUTH_OPERATOR_LOCAL=1 api node apps/api/dist/auth-operator.cjs help
```

This lists available commands without changing data. Replace help with:
- invite EMAIL friend@example.test 86400 (or GOOGLE): create one invitation; stdout contains its secret once. Do not run in CI, log or share terminal output publicly. Send the secret privately; use the invitation flow after public routes are implemented.
- invitations 50: list invitation metadata and status, not secret/hash. Contains personal email addresses.
- users 50: list user IDs, usernames, admission status and supported providers, not passwords or tokens.
- revoke-invite UUID: revoke unused invitation, not an account.
- approve UUID: approve a verified existing account or restore suspended account; does not unlock separate account status.
- suspend UUID: suspend account and revoke active sessions; no data deletion.

Use a returned nextCursor as the second list argument after limit for pagination. JSON output, exit 0 success, 2 rejected input/action, 1 unavailable. Errors are sanitized; no secrets in stderr. No public route, new dependency, migration, or workflow. No operator command has been run against a real deployment. CI uses temporary accounts and subprocesses inside disposable Docker/PostgreSQL. Public auth, object ACL, secure callback and client integration still required.

Maintenance: replace help with `prune-expired 250` (expired short-lived auth records only) or `prune-sessions 250` (existing session/audit retention). Each performs a bounded deletion transaction; no account, invitation or bookmark deletion. See auth-04g1-maintenance.md. Do not schedule until deployed and backed up.

正式私人部署請改用 [AUTH-08d 管理員操作](auth-08d-private-operator.md)；舊範例僅為開發環境。
