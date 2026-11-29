# AUTH-02c：Email 安全啟用（內部核心）

狀態：實作與 CI 驗證階段。沒有新增公開 API、寄信、登入 Session 或正式部署。

## 防止預先註冊帳號接管

第三人可能先以受害者的 Email 註冊並設定自己知道的密碼。若受害者僅點擊驗證信，舊密碼就可能取得已驗證帳號。因此 EMAIL identity 不再允許單純 consumeEmailVerificationToken 啟用。改由 activateEmailAccount(pool, token, newPassword) 接收郵件持有者主動設定的最終密碼（可為本人原先選定的密碼）；不能自動從註冊表單或 URL 帶入。

- 先用既有 Argon2id 政策計算新 hash，避免長時間持有 SQL 鎖；之後交易內依帳號→Token→Identity 鎖順序操作。
- 只允許未驗證、ACTIVE、唯一 EMAIL identity、subject 與原始 Email 綁定一致、沒有任何 Session 的帳號。已驗證、多 Provider 或已有 Session 的帳號不得經此流程變更密碼。
- 原密碼 hash 覆寫、Email 驗證、所有既有一次性 Token 失效在同一交易完成；任何失敗皆回滾。最後使用 DB clock_timestamp 再檢查過期。成功不發 Token、不建立 Session。
- 舊的 token-only consumer 僅保留給沒有 EMAIL identity 的內部驗證；不代表 Google/Apple 登入或綁定流程完成。
- 未來 HTTP 層必須要求明確輸入新密碼及一次性 Token，使用 POST；不可讓 GET、郵件預覽或連結掃描器觸發帳號啟用。
- 尚須加入可信 Mailer、重寄限流、未驗證帳號安全回收／username 更名策略、密碼封鎖清單、Session 與 ACL；不可將本元件直接對外公開。待啟用帳號禁止先取得任何收藏、外部身分或授權。

## CI

tests/auth-email-activation.integration.cjs 在一次性 PostgreSQL 驗證預註冊密碼失效、token-only 拒絕、不同 Token 競態、過期、Email 變更、LOCKED、已有其他 Provider 或 Session 時拒絕、失敗回滾及沒有 Session 發放。舊 AUTH-02a、AUTH-02b 測試仍執行。

