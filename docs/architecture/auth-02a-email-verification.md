# AUTH-02a Email 驗證 Token 生命週期（內部元件）

狀態：程式及 PostgreSQL CI 測試階段。**沒有開放註冊／寄送驗證信／密碼登入 API**。

## 實作與必要安全檢查

- Node.js crypto.randomBytes(32) 建立不可預測的 256-bit Token。原始 Token 只在建立時回傳給未來的受信任郵件寄送層，PostgreSQL 只保存 SHA-256 的 64 位小寫十六進位摘要。
- 預設 15 分鐘有效，最高 60 分鐘，使用者必須已被其他流程驗證且狀態為 ACTIVE、具有未驗證的 primary_email。
- Migration 004 新增 auth_one_time_tokens.email_snapshot（CITEXT）；建立時綁定當時的 Email。舊版不帶 target 的 Token 只能當歷史資料，不可用來驗證。
- consumeEmailVerificationToken 使用 PostgreSQL 交易、FOR UPDATE 與 email_snapshot 條件更新，避免舊驗證信錯誤驗證使用者更改後的新地址。
- 同一 Token 僅能兌換一次；成功時將同一帳號其他未兌換的 EMAIL_VERIFY Token 一併失效。
- 對不存在、已兌換、過期、帳號鎖定、已驗證或 Email 已變更等情況只回傳同一種內部 InvalidEmailVerificationError，不暴露錯誤差異。
- Email 地址在未來的變更流程中必須同時清除 email_verified_at，並撤銷既有驗證碼；否則無法安全啟用對外服務。

## CI 驗收

- node --test tests/auth-email-verification.unit.test.cjs：測試格式、雜湊及非法輸入，不連資料庫、不修改資料。
- docker compose --env-file .env -f infra/compose.yaml exec -T api node - < tests/auth-email-verification.integration.cjs：僅對 CI 一次性 PostgreSQL 建立隨機測試帳號，實際驗證 Token 雜湊、信箱變更、重播拒絕、不同 Token 互斥、過期、鎖定、並行競態與帳號隔離。
- PostgreSQL Volume 重啟後再執行 004 Migration，檢查既有驗證 Token 與原 Email Snapshot 保留，不修改 Demo 收藏或 AUTH-03 Session。

## 尚待完成

AUTH-02b：經審計的 Argon2id 密碼雜湊、Email 格式和帳號註冊驗證、可信郵件服務與寄送速率限制、一次性驗證連結／密碼重設及不可列舉帳號的回應；AUTH-03 Session API 和 AUTH-05 Owner ACL 同樣未完成。此階段絕不能以 Demo Token 取代真實使用者身分。
