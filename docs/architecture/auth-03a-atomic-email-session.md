# AUTH-03a — Email 登入與 Session 原子發放

內部服務，不提供公開 HTTP 路由或 Access Token。loginEmailSession(pool, limiter, input, options) 是 Email 登入唯一預定整合入口；禁止將 authenticateEmailPassword 回傳的 userId 直接交給 issueRefreshSession 發放 Session。

1. 正規化 Email，使用可信 transport IP，先執行 AUTH-02e1 login 速率限制；未提供 limiter 或 backend 不可用 fail closed。錯誤、未驗證、鎖定或未知帳號統一 invalid_email_credentials；無效 Email 使用固定 subject sentinel。
2. 讀取 EMAIL identity，利用原有有界 Argon2id 驗證及 dummy hash。KDF 在交易外，避免長時間持有 DB lock。
3. BEGIN，先鎖 auth_users，再核對 ACTIVE、已驗證、primary_email；鎖定原 identity，核對 id/user/provider/subject/原始 PHC。若密碼重設先完成，舊 proof 無法通過。
4. 同一 client / transaction 建立原有 256-bit refresh session（只儲存 SHA-256）、更新 identity last_used_at；COMMIT 後才回傳。失敗 rollback，不留下 Session。若登入先完成，後續密碼重設仍會撤銷該 Session。
5. CI 使用 disposable PostgreSQL，注入 barrier 在 KDF 完成後、account lock 前暫停登入，先提交密碼重設，再驗證舊 proof 不得發放；亦測試跨帳號輸入、限流故障、未驗證、鎖定、地址不符及 post-insert rollback。

限制：既有 issueRefreshSession 仍供內部受信任測試/未來其他 provider 使用，不能直接暴露給客戶端。公開前必須完成 Access Token、每次 Session 活性檢查、HTTP 錯誤映射、可信 Proxy、ACL 和正式 Worker；本 PR 不修改正式資料或啟用登入端點。
