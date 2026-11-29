# AUTH-02d：密碼重設及 Session 撤銷

內部核心，未提供 HTTP API、Mailer 或正式登入。沿用 003/004 Schema 及 email_snapshot，不新增破壞性 migration。

- 僅對 ACTIVE、已驗證且 EMAIL identity subject 與 primary_email 相符的帳號寄發內部重設信封；OAuth-only、未驗證及不存在帳號不發 Token。
- 256-bit CSPRNG opaque token，僅 SHA-256 入庫；目的 PASSWORD_RESET、Email snapshot 綁定、15 分鐘預設、最多 60 分鐘。不同寄發不會先撤銷其他連結，以避免未驗證的請求使合法連結失效。
- 使用原有 Argon2id 密碼政策；先廉價查 Token 是否存在與有效，再 KDF，交易內重新核對；舊 Token、錯誤用途、過期、地址變更和鎖定一律拒絕。
- 帳號→Token→Identity→Session 固定鎖定順序；交易式更新密碼、消耗所有未兌換 Token、撤銷該帳號所有 Session（含其他裝置及其他 Provider 的 Session）。其他帳號不受影響。失敗完整回滾。
- AUTH-03 的 rotate/revoke 先鎖帳號，再鎖 Session，避免密碼重設、family replay/revoke 及不同 Token 輪替產生 deadlock 或漏撤銷；內部 session issuance 也先鎖帳號且拒絕未驗證 EMAIL 帳號。
- 重要限制：既有 issueRefreshSession 仍是受信任內部 helper，不是登入端點。未來 Email Login 必須在同一個 account-lock transaction 中重新驗證 password hash/version 與狀態後建立 Session；不得先呼叫 authenticate 再盲目用 userId 發放，否則會有 stale-credential race。所有未來 access token 驗證須查 Session 狀態，否則密碼重設無法即時撤銷 JWT。
- HTTP 層必須統一回應（未知、未驗證、已知 Email 不得可列舉）、限制 IP/帳號/全域頻率、避免記錄 Token 和密碼，使用可信郵件服務；不能將內部信封傳回客戶端。變更 Email 流程必須清除驗證狀態並撤銷舊 Token；此功能尚未開放。
- 新增測試執行於一次性 CI PostgreSQL：tests/auth-password-reset.integration.cjs。驗證密碼替換、重播、過期、帳號隔離、Session 全部撤銷、競態、OAuth-only 及未驗證拒絕，保留既有 AUTH-03 與 AUTH-02 測試。
