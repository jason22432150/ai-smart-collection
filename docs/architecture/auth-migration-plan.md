# M0 → MVP 身分驗證與資料權限遷移設計

狀態：**設計文件，尚未實作**。此文件延續 PRD v1.9.1（Email、Google、Apple 登入；不同使用者資料隔離；指定好友共享；不自動依 Email 合併身份）。M0 的單一 Demo User + Demo Bearer Token **僅供本機 PoC**。

## 1. 現況與安全界線

- 現有 `apps/api/src/demo.guard.ts` 驗證全域 Demo Token。
- 現有 `apps/api/src/bookmarks.controller.ts` 的 `DEMO_USER` 是固定 UUID，所有持有 Token 者共用該擁有者；**不是多使用者授權**。
- 現有 `apps/api/db/001_init.sql` 的 `bookmarks.owner_id` 已保留 owner UUID，但尚無 `users` FK、Sessions 或 ACL。
- Mobile Demo Token 暫存在 Expo SecureStore；這不使 Demo Token 具備正式授權安全性。
- 正式部署時必須**禁止** Demo Guard 與固定 Demo User 代替真正身分驗證；不得公開 M0 API 作為正式服務。

## 2. 目標資料模型

### users

`id UUID PK`、`username CITEXT UNIQUE`、`primary_email`（僅顯示／通知用途）、`email_verified_at`、`status`（ACTIVE / LOCKED / DELETION_PENDING）、`created_at`、`updated_at`。

### auth_identities

`id UUID PK`、`user_id FK users`、`provider`（EMAIL / GOOGLE / APPLE）、`provider_subject`、`password_hash NULL`、`created_at`、`last_used_at`。加 `UNIQUE(provider, provider_subject)`；EMAIL 的 subject 為明確正規化後的驗證地址。Google / Apple 以其受驗證之 subject 為鍵，**不是 email**。

- Email 密碼採 Argon2id 與經過管理的參數，禁止明文或可逆儲存。
- Google/Apple 身分經完整 OIDC/OAuth 驗證後才建立或登入；發行者、audience、exp、nonce/state/PKCE（依流程）均必須驗證。
- **不得因 email 相同就自動連結不同 provider**，即使郵件是 verified；須有既有 Session + 明確連結操作，並處理衝突及 re-auth。
- Apple 隱藏電子郵件（private relay）不得當成固定的公開地址；以 provider subject 為主鍵。

### sessions

`id UUID PK`、`user_id FK`、`refresh_token_hash`、`refresh_family_id`、`created_at`、`last_used_at`、`expires_at`、`revoked_at`、`device_label`。將 refresh token 只存 **hash**；每次 refresh 旋轉並識別 refresh 重用，應能撤銷該 token family。

- 建議短期 Access Token（例如 15 分鐘，可在 ADR 更新）；簽章金鑰需輪替、驗證 iss/aud/exp、禁止接受不安全演算法。
- 伺服器端 Session 可即時撤銷，敏感操作重新驗證。
- Mobile 使用 Expo SecureStore 存取裝置憑證；不要放在 AsyncStorage、URL、日誌或公開 Github Actions Artifacts。
- Web 端 refresh session 採 Secure / HttpOnly / SameSite Cookies，另對跨站請求施行 CSRF 防護及 Origin 檢查；不要直接複製 Mobile Token 策略到 Web。

### verification / audit

驗證信、重設密碼、Email 更改使用**一次性、短效、雜湊儲存**的專用 token；未驗證／過期必須拒絕。稽核事件記錄登入、登出、連結／解除、授權異動及敏感資料讀取，避免存密碼、Token、私人本文。

## 3. 物件級授權（Bookmarks / AI / Friend Sharing）

1. 每一個 Bookmark 以 `owner_id` 及 Session 綁定查詢；不得從使用者輸入 `owner_id` 覆蓋。
2. 只有明確被分享者可依授權範圍看 `SUMMARY` 或 `ANALYSIS`；`personal_note`、`user_intent`、私人附件預設不可共享。
3. 撤銷分享、封鎖、刪帳後，API、RAG、Cache、Worker 必須重新查權限，不能用舊的向量索引取得撤銷的私人資料。
4. 對每個 API、背景 Job 與管理員查詢分別驗證 ACL；禁止讓 LLM 自行判定 ACL 或生成任意 SQL。
5. PostgreSQL RLS 可作為防禦縱深；不能把它視為 API 層授權的替代品。跨租戶測試不可少。

## 4. 離線佇列與多帳號隔離

目前 SQLite 待同步收藏是在**本機**建立，沒有真實帳號歸屬。轉成正式登入後必須：

- 將待同步佇列與目前登入的 `user_id` 綁定；本機尚未登入的資料保持 unclaimed，不得默默上傳至當前帳號。
- 首次登入時，對未認領的本機收藏顯示「匯入到此帳號」的明確確認；登出、切換使用者時暫停上傳並限制其他帳號讀取既有私密資料。
- 伺服器上 `(owner_id, canonical_url)` 唯一，補強 idempotency ledger `(owner_id, client_request_id)` 的重試契約，避免斷線回復後重送造成錯誤。
- Session 失效後停止自動重試，進入需要重新登入狀態；不得 fallback 到 Demo Token。
- 前景自動重試現階段僅是 M0 PoC 功能，正式版須重新設計 Session 更新、同步取消及帳號切換的競態處理。

## 5. API 契約（規劃階段）

| Method | Path | 用途 |
|---|---|---|
| POST | /api/v1/auth/register | Email 註冊（速率限制、Email 驗證） |
| POST | /api/v1/auth/login | Email 密碼登入 |
| POST | /api/v1/auth/verify-email | 驗證 Email Token |
| POST | /api/v1/auth/password/forgot | 寄發重設連結，避免帳號列舉 |
| POST | /api/v1/auth/password/reset | 單次使用 Token 重設密碼並撤銷舊 Sessions |
| POST | /api/v1/auth/oauth/google | 交換並驗證 Google OAuth/OIDC 憑證 |
| POST | /api/v1/auth/oauth/apple | 交換並驗證 Apple OAuth/OIDC 憑證 |
| POST | /api/v1/auth/link/:provider | 已登入使用者以 re-auth 連結身分 |
| POST | /api/v1/auth/refresh | Refresh Token 旋轉 |
| POST | /api/v1/auth/logout | 撤銷目前 Session |
| POST | /api/v1/auth/logout-all | 撤銷全部 Sessions |
| GET | /api/v1/auth/sessions | 查詢裝置登入清單 |
| DELETE | /api/v1/auth/sessions/:id | 遠端登出裝置 |
| GET | /api/v1/me | 目前帳號摘要（不得暴露秘密） |

錯誤需使用一致的錯誤碼，敏感失敗對外回覆不透露帳號是否存在。所有修改路由需要明確限速、Schema 驗證、授權和 audit。

## 6. 無損遷移與切換策略

Phase A — **並行建表**：新增 `002_auth_identity.sql`（users、identities、sessions、verify/reset tables），保留既有 `bookmarks` 資料；新 migration 可重複套用且有回滾規劃。不要修改現有已部署的 `001_init.sql` 來冒充遷移。

Phase B — **雙路線開發／測試**：Dev PoC Demo Guard 只能在明確 `ALLOW_DEMO_AUTH=true` 且非 production 的環境使用；正式驗證 Guard 跑在新的 /auth 路由及 Bookmark API。若採用 feature flag，預設應關閉。

Phase C — **ACL 強制**：所有受保護端點從 Session 取得 owner，不再使用硬編碼 Demo UUID。加入 FK 與每使用者 Unique Index，並針對舊資料確認可維持孤立或受控映射。

Phase D — **資料匯入**：**絕對不能把所有 Demo User 的收藏自動分配給第一個註冊的人**。只在受信任的本機 PoC 由擁有者明確要求時，以一次性管理員工具或一次性匯入憑證完成移轉；匯入後撤銷匯入憑證，留 audit；若無法確認歸屬，就保持舊 Demo 資料不對外可見。

Phase E — **正式切換**：部署前移除／強制停用 Demo Guard，所有對外路由完成權限檢查，秘密與會話輪替驗證，手機與 Web 流程驗收後方能上線。

## 7. 驗收測試（必須可以在 CI 重複執行）

- 註冊、驗證信、密碼登入、重設密碼、速率限制；錯誤不可列舉使用者。
- Google / Apple 成功、錯誤的 iss/aud/nonce/exp/state/PKCE、重複 subject，不能誤連結同 Email 的兩個 provider。
- Refresh rotate 成功／重用 token family 撤銷／登出後拒絕使用、移除裝置的 Session。
- User A/B 各有相同 URL，必須存為獨立 Bookmark；所有列表、ID 讀寫及 Worker 都不跨帳號。
- 好友分享撤銷後，該好友對原本的 API / AI 檢索 / 快取存取立即失敗。
- 登出或切換帳號時，未同步本機資料不會自動送到新帳號；認領需使用者確認。
- Demo Token 在 production 明確失效；Demo User 既有資料不得對新使用者公開。
- 攻擊面測試涵蓋 CSRF、JWT 混淆、Session fixation、暴力登入、Token 洩漏以及帳號綁定競態。

## 8. 後續實作拆分（尚未開始）

AUTH-01：SQL Migration + 資料模型與 idempotency 範圍。
AUTH-02：Email / Password / Email Verification / Reset。
AUTH-03：Session + Refresh Rotation + Logout + Audit。
AUTH-04：Google / Apple OAuth + explicit Account Linking。
AUTH-05：Bookmark/API/Worker ACL，跨帳號自動化 E2E。
AUTH-06：Mobile SecureStore Session 與 SQLite 帳號歸屬／認領 UI。
AUTH-07：Web Cookie Session、CSRF 與部署安全。
AUTH-08：正式切換 Demo Auth 下線及資料遷移演練。

本文件僅關閉「規劃與決策」工作，**不宣稱上列功能已實作**。
