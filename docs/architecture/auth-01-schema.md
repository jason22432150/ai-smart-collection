# AUTH-01：正式身分資料庫基礎（尚無登入 API）

## 變更
`apps/api/db/003_auth_identity.sql` 在原本 `001_init.sql` 與 `002_bookmark_requests.sql` 後執行，新增：

- `auth_users`：UUID、大小寫不敏感的帳號名稱（CITEXT）、主要 Email、驗證時間、狀態。
- `auth_identities`：EMAIL／GOOGLE／APPLE，唯一索引 `(provider, provider_subject)`；EMAIL 必須是小寫 Subject 且有 Argon2id 格式密碼雜湊，第三方 Provider 不存密碼雜湊。
- `auth_sessions`：使用者、Refresh Token **雜湊**、Token family、過期與撤銷時間；不允許儲存不符合 64 位小寫十六進位格式的 Token Hash。
- `auth_one_time_tokens`：Email 驗證、密碼重設、Email 變更的短效雜湊 Token 紀錄。

Email 欄位不當作跨 Provider 的自動合併鍵，Google／Apple 必須以受驗證的 Subject 對應身分。Session 刷新、OAuth／OIDC 驗證、Email 驗證信、ACL 以及個人收藏權限**尚未實作**；這些資料表本身不構成完成的登入安全性。

## 舊資料安全

此 Migration 僅建立額外的表與索引，**不修改**既有 `bookmarks`、`bookmark_ingest_requests`，更不會將固定 Demo Owner 的資料歸給新使用者。

已有 PostgreSQL Volume 的 Docker Compose 使用獨立 `migrate` 服務依序套用 002、003 SQL；SQL 使用 IF NOT EXISTS 讓重啟再次套用不會刪資料。正式環境仍應配合備份、版本化 Migration 紀錄與升級演練。

## CI 檢查

`tests/sql/auth_identity.smoke.sql` 以 Transaction + Rollback 驗證使用者互不混同、相同 Provider Subject 不得跨帳號重複、Email 密碼欄位規則、Refresh Hash 格式與 Token 建立，接著插入僅供 CI 的持續性測試帳號。

`tests/sql/auth_identity.after-restart.sql` 在 PostgreSQL Volume 重啟與 Migration 重新執行後確認使用者與 Apple 身分仍在。

由既有 GitHub Actions Docker／PostgreSQL Integration Job 執行這些 SQL；這些指令會在**一次性測試資料庫**寫入測試資料，**不要對家用／正式資料庫直接執行**。

## 下一步

AUTH-02 Email/Password 註冊、Email 驗證與重設；AUTH-03 Session/Refresh Rotation；AUTH-04 Google/Apple OIDC；AUTH-05 資料所有權與 ACL。需要在所有路由與離線 SQLite 實作帳號隔離後才能把 Demo API 下線並宣告正式登入完成。
