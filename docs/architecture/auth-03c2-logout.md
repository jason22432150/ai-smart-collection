# AUTH-03c2 — 目前裝置與全部裝置登出（內部）

- logoutCurrent derives owner and current refresh family from a verified Access Token, rechecks the actor under account-first transaction locks, and revokes every unrevoked row in that family. Ignores caller-supplied userId/familyId.
- logoutAll revokes every unrevoked session row belonging to the verified user in the same account-first transaction. Concurrent refresh is serialized: an already-created successor is revoked, or a later refresh is refused. New legitimate logins after commit remain possible. Other users are never affected.
- Both require operation-specific IP/hashed-token/global rate limits, valid JWT and active actor session. Failure rolls back. Repeated logout with a revoked JWT is rejected, not accepted as authenticated. Clients must clear local credentials even if server logout fails, and distinguish unconfirmed remote revocation. No public endpoint, browser cookie/CSRF handling, re-auth gate for sensitive actions, or audit event storage yet.
- Retain revoked rows for replay detection. CI tests use disposable PostgreSQL and actual JWTs, including actor stale proof, rollback and cross-user isolation.
