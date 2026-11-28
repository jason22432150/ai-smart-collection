# AUTH-03 Refresh Session 內部核心（尚未提供正式登入）

本階段實作位於 apps/api/src/auth-session.cjs，沒有新增對外 HTTP Endpoint。

## 已有功能

- 使用 Node.js crypto.randomBytes(32) 產生 256-bit 不可預測的 Opaque Refresh Token。
- PostgreSQL auth_sessions 只存 SHA-256 雜湊（64 位小寫十六進位）；明文 Token 只在建立及輪替時回傳，禁止記錄至日誌。
- issueRefreshSession(pool, authenticatedUserId, options) 只接受已經由其他流程完成驗證的使用者 ID。預設有效期 30 天，可縮短但不可延長超過 30 天。
- rotateRefreshSession(pool, refreshToken) 使用交易和 SELECT FOR UPDATE，舊 Token 立即撤銷，產生新 Token，且不延長該 Family 最初的絕對有效期限。
- 若已撤銷的 Token 被重複提交，將相同 Session Family 全部撤銷，包括剛剛更新後的 Token。這有助於偵測重播攻擊；但使用者端也必須把並行 Refresh 合併成一次請求，以免自行引發 Session 撤銷。
- revokeRefreshFamily(pool, token) 用於使用者登出或偵測外洩時撤銷該 Family。鎖定帳號與過期 Session 也會拒絕輪替並撤銷 Family。

## 驗證方式

- npm run test:unit：只執行資料無關的 Token 格式、雜湊與輸入檢查，不會連線 PostgreSQL。
- GitHub Actions 的 NestJS + PostgreSQL E2E Job 內執行「docker compose --env-file .env -f infra/compose.yaml exec -T api node - < tests/auth-session.integration.cjs」：會對一次性的測試資料庫建立兩個隨機測試使用者，驗證實際 Session 建立、輪替、重播撤銷、並行刷新、跨使用者隔離、鎖定及過期情境。測試結束刪除測試使用者。

注意：整合測試指令會寫入 PostgreSQL Session 與帳號資料，只能用在一次性的開發／CI 資料庫，不能直接對正式環境執行。

## 尚未完成與不提供的能力

- 尚未提供 Email 註冊與密碼 Argon2id 驗證、Email 驗證信、Google/Apple OIDC。
- 尚未提供公開的 /auth/login、/auth/refresh、/auth/logout、Access Token、Session 權限 Guard。
- 目前 Bookmarks API 仍由明確啟用的 Demo Guard 控制，絕對不能當成正式多帳號系統。
- 正式 Session API 必須另行加入速率限制、CSRF/Cookie 策略（Web）、Audit Log、Refresh Token Rotation Endpoint、Client 單飛保護及 ACL E2E。

這份內部核心不得作為完成正式登入或可對公網提供服務的證據。
