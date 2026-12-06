# AI Smart Collection（智慧收藏）

> **2026-12-03 開發範圍更新（優先於既有雙平台規格）：** 依使用者要求暫停 iOS 專屬功能、簽署、真機驗收及自動原生建置；目前僅推進 Android、Web、Backend。保留既有 iOS 程式、Expo Config Plugin、Share Extension、歷史驗收紀錄及手動 `ios-simulator` QA 入口。不將 iOS 列為當前 Android/Web 開發與發行阻擋條件，但不得宣稱 iOS 已驗收。共用程式仍維持跨平台架構，恢復 iOS 開發須由使用者明確指示。

> React Native + Expo / NestJS / PostgreSQL / Docker Compose — Milestone 0 開發骨架。
>
> **狀態：可供開發的 PoC 原始碼；尚未完成 Android/iOS 真機驗收、正式登入或 AI 分析。**

## 產品目標

從 Instagram、YouTube、Threads 等 App 的系統分享介面，可靠地收藏 URL；允許離線保存、恢復後同步、跳回原平台。後續依 [PRD v1.9.1](docs/PRD-v1.9.1.md) 加入文章／影音／留言 AI、每任務模型路由、好友指定分享、RAG 與查證。

## 已有程式碼（M0）

- `apps/mobile`：Expo SDK 58 + Expo Router + `expo-sharing` 的實驗性分享接收；以 SQLite 儲存待同步 URL；手動新增、同步、開啟來源頁面；Demo API Token 儲於 SecureStore。
- `apps/api`：NestJS 的 `GET /health`、`GET /api/v1/bookmarks`、`POST /api/v1/bookmarks`，簡單 Demo Token Guard、PostgreSQL 儲存、URL 去重及 `(owner_id, clientRequestId)` 冪等契約。
- `infra/compose.yaml`：PostgreSQL、Redis（供後續 Worker 使用）及 API；API image 以 Monorepo 根目錄及已提交的 `package-lock.json` 進行可重現建置。
- `.github/workflows/ci.yml`：原始碼結構檢查、無相依單元測試、Node TypeScript 檢查、Expo 設定檢查及 API Docker Build。
- `docs/m0-acceptance.md`：Android/iOS/離線驗收矩陣。

**未完成**：正式 Email/Google 登入、好友、媒體持久化、AI 工作佇列、RAG、Credits；Android/iOS 真機分享接收需要驗證。不能把 Demo Bearer Token 當正式認證。

## 先決條件

Node.js 22、npm、Docker Compose；Android Studio 或 Xcode／macOS 用於原生 Development Build。此專案不要使用 Expo Go 來驗收 Share Extension。

## 本機啟動（每個指令的原因）

1. `cp .env.example .env`：建立本機設定副本；**作用**：保留 Git 內公開的範本、不會提交你的私人密碼。然後修改 `.env` 中的 `POSTGRES_PASSWORD` 與 `DEMO_BEARER_TOKEN` 為長度足夠的隨機值，並且**只在受信任的本機 PoC 將 `ALLOW_DEMO_AUTH=true`**。這是 Demo API 的明確啟用開關，預設關閉。**不要沿用範例的佔位符。**
2. `docker compose --env-file .env -f infra/compose.yaml up -d --build`：啟動 PostgreSQL、Redis 與 NestJS API；全新資料卷會執行 `001_init.sql`，另由獨立 `migrate` 服務對新舊資料卷皆執行可重複的 `002_bookmark_requests.sql`。**作用**：產生本機 PoC 後端服務，不會部署到外網。
3. `docker compose --env-file .env -f infra/compose.yaml ps`：檢查容器健康狀態；**作用**：確認 API 與 PostgreSQL 是否正常起來。
4. `npm ci`：根據已提交的 `package-lock.json` 安裝 Workspace 相依套件；**作用**：固定解析版本，且在 Manifest／Lockfile 不一致時拒絕安裝，避免開發機與 CI 不一致。
5. `npm run typecheck`：執行 API 與 Mobile TypeScript 檢查；**作用**：提前發現型別或不相容套件錯誤。
6. `npm run mobile:start`：啟動 Expo Metro；**作用**：供開發版手機 App 連線。Share Receiving 需要實際 Development Build，非 Expo Go。
7. `npm run test:unit`：執行無外部相依的 URL 正規化與結構測試；**作用**：檢查去重及危險 URL 的基本防護。

如果 Android 模擬器使用 `localhost` 存取主機 API，可用 `http://10.0.2.2:3000` 作開發測試；實際手機需可到達的 HTTPS URL，**不要在公網上暴露 Demo API**。正式版必須以真正 Session/OIDC 取代 Demo Token，並通過完整授權測試。

## GitHub 設定

已建立公開儲存庫 [`jason22432150/ai-smart-collection`](https://github.com/jason22432150/ai-smart-collection)，預設分支為 `main`；GitHub Actions 在 push / PR / 手動觸發。不要提交 `.env`、Token、API Key、憑證或真實使用者資料。公開專案的 PR 不能取得部署用 Secrets。

已在 GitHub Actions 建立基礎與資料庫整合測試，成功狀態請查看 [Actions 頁面](https://github.com/jason22432150/ai-smart-collection/actions)。由於本機環境無法連接 npm Registry，CI 使用已提交的 `package-lock.json` 配合 `npm ci`，確保 Workspace 安裝可重現。API Dockerfile 已採用根目錄 Workspace Lockfile 與 `npm ci`，且相關 Docker Build／資料庫整合 CI 已通過。

## 安全界線

- 首次收藏時只保存 URL，**不會主動去讀取外部網頁**；後續解析、AI、查證遵守各自使用者授權。
- Demo Token 只用於受信任的本機網路／PoC，不是正式身份驗證。
- 只有 HTTPS/HTTP URL 可收藏，禁止包含帳密的 URL；後端不使用此 URL 發起外部請求。
- Expo 分享接收仍為實驗性能力；官方註明 iOS 目前開啟主 App 的方式可能因平台政策變動。

官方文件： [Expo Sharing](https://docs.expo.dev/versions/latest/sdk/sharing/) · [Expo Development Builds](https://docs.expo.dev/develop/development-builds/introduction/) · [GitHub Actions](https://docs.github.com/actions)
## M0 CI 延伸驗證

- 分享文字解析支援提取多個網址、移除追蹤參數及去重；避免將圖片的檔案 URI 誤認為網址。
- `npm run test:unit`：Node 22 執行 7 項不依賴 Expo 原生環境的 URL／分享／同步傳輸測試。
- `NestJS + PostgreSQL E2E`：以臨時 Docker Compose 環境驗證未授權、收藏新增、URL 去重、列表及不支援的 URL 拒絕；測試後自動移除容器。
- 傳送 Demo Token 前會檢查 API 連線；非本機開發 API 必須使用 HTTPS。
- `TypeScript / Expo config` 使用 `npm ci`，仍可產出 `workspace-package-lock` Artifact 作為比對證據。
- GitHub CI 成功不等於 Android／iOS 分享接收已通過真機驗收；請依 `docs/m0-acceptance.md` 逐項記錄。

## GitHub Actions 原生建置證據

- Android 透過 `.github/workflows/native-qa.yml` 產生 Debug APK，並驗證編譯後 Manifest 的分享宣告。
- iOS 透過 `.github/workflows/native-qa.yml` 產生 Simulator `.app`，`scripts/verify_ios_share_extension.py` 會驗證內嵌 Expo Share Extension 的 bundle ID、執行檔及文字／網址／圖片支援。
- **CI 編譯成功不等於真機分享驗收完成。** Simulator 版不能裝到實體 iPhone，仍須進行真機簽章與來源 App 實際分享測試。

## M0 API 契約

- [OpenAPI 3.1 規格](docs/api/openapi.m0.json)：記錄 Demo Bearer Token、健康檢查、收藏讀寫及 `clientRequestId` 的 409 衝突回應。
- `npm run check:openapi`：在 CI 內檢查關鍵 API 方法、授權描述與規格中的 schema references，避免欄位描述缺漏；執行只讀取文件，不會啟動 API 或存取資料庫。
- **注意**：M0 API 仍只適合可信環境 PoC；這份規格不代表 Email/Google 正式驗證已實作。

## Demo API 啟動安全限制

[規則與指令說明](docs/m0-demo-auth-safety.md)：必須明確設定 `ALLOW_DEMO_AUTH=true` 且 `NODE_ENV=development` 或 `test` 才能啟動 Demo 身分驗證；`production` 不允許啟動單一固定擁有者的 API。正式登入及 ACL 尚未實作。

## AUTH-03 內部 Refresh Session（仍未開放登入）

[內部 Refresh Token 輪替及 PostgreSQL CI 規格](docs/architecture/auth-03-refresh-session.md)：提供 Token 雜湊儲存、交易式一次性輪替、重播撤銷整個 Family 及跨帳號隔離測試。**尚未開放 Email/Google 登入或外部 Session API。**

## AUTH-02a Email 驗證基礎

內部 Email Token 的雜湊保存、原始 Email 綁定、一次性兌換與 PostgreSQL 競態測試請見 [AUTH-02a 技術說明](docs/architecture/auth-02a-email-verification.md)。**尚未提供對外註冊、寄信或登入服務。**

## AUTH-02b Email 密碼內部核心

[AUTH-02b 技術說明](docs/architecture/auth-02b-email-password.md)：Argon2id、交易式未驗證帳號註冊、已驗證帳號密碼檢查及 PostgreSQL CI 測試。**沒有開放 HTTP 註冊／登入、寄信、密碼重設或正式 Session API。**

## AUTH-02c 安全 Email 帳號啟用

[AUTH-02c 技術說明](docs/architecture/auth-02c-email-activation.md)：Email 持有者設定最終密碼、交易式替換預註冊密碼及消耗驗證 Token，防止 token-only 啟用 EMAIL 帳號。仍未提供 HTTP 登入服務。

## AUTH-02d 密碼重設內部核心

[AUTH-02d 技術說明](docs/architecture/auth-02d-password-reset.md)：Email 綁定的一次性重設 Token、交易式 Argon2id 密碼更新與全部 Session 撤銷；與 Refresh 輪替共用帳號鎖。尚未提供對外郵件或登入 API。

## AUTH-02e1 分散式限流核心

[Redis 限流與安全政策](docs/architecture/auth-02e1-rate-limit.md)：內部 Lua 原子限流、IP/Subject/全域限制、重寄冷卻、HMAC key 與 Redis CI。尚未連接正式 Redis client 或 HTTP 路由。

## AUTH-02e2 Redis 與 SMTP 內部傳輸層

[傳輸層技術說明](docs/architecture/auth-02e2-transport-adapters.md)：固定版本的 Redis Client 與憑證驗證 SMTP、一次性郵件碼範本、真實 Redis 與本機 TLS SMTP CI。仍未提供對外 Auth API 或實際郵件工作佇列。

## AUTH-02e3 非同步郵件請求核心

[郵件佇列設計](docs/architecture/auth-02e3-mail-queue.md)：加密短期佇列、已知/未知 Email 統一請求、原子單次領取與不確定投遞不自動重試。尚未啟動正式 Worker 或公開路由。

## AUTH-02e4 離線密碼政策

[弱密碼封鎖清單](docs/architecture/auth-02e4-password-policy.md)：新密碼統一檢查、離線清單與帳號相關弱密碼防護；既有登入不改變密碼驗證規則。

## AUTH-03a 原子 Email 登入核心

[登入交易設計](docs/architecture/auth-03a-atomic-email-session.md)：先限流與 Argon2id，再以帳號鎖重新核對密碼雜湊並原子發放 Refresh Session；仍無公開 Auth API。

## AUTH-03b Access Token 核心

[JWT 與 Session 驗證設計](docs/architecture/auth-03b-access-token.md)：ES256 短效 JWT、固定 issuer/audience、金鑰輪替與每次資料庫 Session 活性檢查。仍未啟用公開 Auth API。

## AUTH-03c1 裝置 Session 管理

[裝置清單與遠端登出](docs/architecture/auth-03c1-device-sessions.md)：固定 family 識別、分頁、帳號隔離及交易內即時撤銷；仍無公開 Auth API。

## CI 與分支管理

日常使用 `CI`，原生建置與驗收集中於 `Native QA`。正常流程保留 `main` 與單一開發分支，PR 驗收後 squash merge，清理已合併分支。原生工作可手動選擇 `development`、`all` 或個別 target。共用 lockfile 變更仍觸發原生檢查，以避免漏掉跨 workspace 依賴。

## AUTH-03c2 目前與全部裝置登出

[登出交易設計](docs/architecture/auth-03c2-logout.md)：已驗證 Session 綁定、原子撤銷與跨帳號隔離。尚無公開 Auth API。

## AUTH-03c3 安全事件紀錄

[安全稽核設計](docs/architecture/auth-03c3-security-events.md)：固定事件類型、交易一致性及敏感資訊最小化。尚無公開稽核端點。

## AUTH-03c4 Session 與稽核保留政策

[批次清理設計](docs/architecture/auth-03c4-retention.md)：Session 到期後保留 7 天、稽核 90 天、受限批次與重播紀錄保護；尚未啟用正式清理排程。

## AUTH-03c5a 原子 Token Pair 簽發

[交易內 JWT 簽發](docs/architecture/auth-03c5a-token-issuance.md)：登入與 Refresh 在提交前完成簽發，失敗回滾；網路交付不確定性另行處理。

## AUTH-03c5b 未確認交付 Session

[首次使用確認與安全復原](docs/architecture/auth-03c5b-delivery.md)：新 Token Pair 5 分鐘確認期限、逾期拒絕及重播紀錄保留。未啟用公開 Auth API。

## AUTH-04a OIDC 登入交易

[State、Nonce 與 PKCE 基礎](docs/architecture/auth-04a-oidc-attempt.md)：一次性登入交易、用戶端綁定及固定 callback profile；尚未開放 Google 或開放登入端點。

## AUTH-04b Google OIDC

[Google 授權碼交換及 ID Token 驗證](docs/architecture/auth-04b-google-oidc.md)：固定 HTTPS 端點、RS256、Nonce、at_hash 及一次性 PKCE 交易。尚未開放正式登入。

## AUTH-04d 第三方帳號與 Session

[Provider Subject 身分與原子登入](docs/architecture/auth-04d-oidc-login.md)：Google 獨立帳號、交易內簽發與稽核、不依 Email 自動連結。尚無公開登入端點。

## 私人部署範圍（2026-11-29）

僅供指定人員私人使用，不上架商店；正式登入只支援 Email 與 Google。Apple 登入程式及 CI 測試已移除，保留 iOS 分享與建置。正式登入前須完成邀請／准入 Gate；目前仍無公開註冊或登入 API。歷史 Apple schema 與稽核資料保留，Apple-only 身分不再具備登入或 Token 使用資格。

## PRIVATE-01a 私人邀請核心

[邀請碼生命週期](docs/architecture/private-01a-invitations.md)：指定 Email 與登入方式、短效一次性邀請、雜湊保存、交易式兌換。尚未接入正式註冊或管理入口。

## PRIVATE-01b 受邀 Email 註冊

[信箱驗證後原子建立帳號](docs/architecture/private-01b-invited-email.md)：無預先佔用帳號、15 分鐘驗證碼、邀請與信箱雙重證明，尚無公開 API。

## PRIVATE-01c Google 邀請註冊

[Google 受邀准入](docs/architecture/private-01c-invited-google.md)：首次帳號必須持有邀請碼並符合 Google 簽章驗證的信箱，交易內消耗；既有未獲准帳號不自動放行。仍無公開 API。

## PRIVATE-01d 帳號准入

[帳號核准與停權](docs/architecture/private-01d-admission.md)：預設待核准、受邀原子核准、停權撤銷 Session、恢復後重新登入；尚無管理入口或公開 API。

## PRIVATE-02 本機管理工具

[管理員 CLI 操作說明](docs/architecture/private-02-operator.md)：使用既有伺服器 Docker 權限管理邀請、帳號核准及停權，不額外開放管理 API。

## Session 安全性補強

重播撤銷不因單一稽核寫入失敗而回滾；保留固定警告供維護。Session 清理先鎖定帳號並保護未驗證 EMAIL 歷史紀錄。仍無公開 Auth API。

## AUTH-04e1 帳號連結重新驗證

[短效一次性授權](docs/architecture/auth-04e1-reauth.md)：現有 Email 密碼重新驗證、Session 綁定、5 分鐘期限；Google 實際連結尚待實作。

## AUTH-04e2 Google 帳號連結

[顯式 Google 身分連結](docs/architecture/auth-04e2-google-link.md)：獨立 OAuth 用途、一次性重新驗證、同帳號綁定、交易式稽核及舊 Session 撤銷；尚無公開 API。

## AUTH-04e3 Google 帳號新增 Email

[反向帳號連結](docs/architecture/auth-04e3-email-link.md)：專用 Google 身分驗證、信箱驗證碼、Argon2id 密碼、原子連結與舊 Session 撤銷；尚無公開 API。

## AUTH-04f 解除帳號連結

[解除登入身分](docs/architecture/auth-04f-unlink.md)：驗證保留的登入方式、禁止移除最後一種、原子撤銷 Session；尚無公開 API。

## AUTH-04g1 身分驗證維護

[限量過期資料清理](docs/architecture/auth-04g1-maintenance.md)：管理員 CLI 提供短效授權及既有 Session／稽核維護，尚未自動排程。

## AUTH-04g2 登入資格一致性

[共用登入與 Session 資格](docs/architecture/auth-04g2-eligibility.md)：拒絕無有效登入身分的帳號、統一 JWT 與 Refresh Token 資格，尚未開放正式 API。

## AUTH-05a 收藏資料所有權

[資料庫所有權約束](docs/architecture/auth-05a-bookmark-ownership.md)：正式帳號外鍵、同擁有者請求紀錄、保留 Demo 資料；尚未啟用正式收藏 API 授權。

## AUTH-05b JWT 收藏 API 測試模式

[JWT Guard 與收藏 ACL](docs/architecture/auth-05b-jwt-preview.md)：僅限測試環境，正式部署仍關閉；Demo 與 JWT 不互相 fallback。

## AUTH-05c 收藏隔離驗收

[跨帳號及 Session 競態測試](docs/architecture/auth-05c-bookmark-isolation.md)：並行重試、簽章宣告、登出、輪替與撤銷鎖定驗收，資料庫暫時故障回覆 503。

## AUTH-06a1 Native Email 登入 HTTP 預覽

[登入、Token 更新、登出與帳號資料](docs/architecture/auth-06a1-native-http.md)：測試環境的 JWT HTTP 模式，真實 Redis 限流，正式部署尚未開放。

## AUTH-06a2a 私人邀請註冊 HTTP 預覽

[邀請及信箱驗證 API](docs/architecture/auth-06a2a-invite-http.md)：測試限定 TLS SMTP，沒有邀請不能註冊，不回傳驗證秘密。

## AUTH-06a2b 密碼重設 HTTP 預覽

[忘記密碼與非同步郵件佇列](docs/architecture/auth-06a2b-reset-http.md)：測試限定、統一接受回應、一次性重設碼及 Session 撤銷。

## AUTH-06a3a Google 登入 HTTP 預覽

[Google 授權 JSON API](docs/architecture/auth-06a3a-google-http.md)：專用測試設定、PKCE、私人邀請、無自動帳號合併；尚未完成實際回呼與 App 串接。

## AUTH-06a3b Google 回呼預覽

[Google HTTPS 回呼與 App 交接](docs/architecture/auth-06a3b-google-callback.md)：加密暫存、私密 client binding、固定不含秘密的 App 返回連結，正式 HTTPS 與實機整合待完成。

## AUTH-06a4a 登入裝置管理 HTTP 預覽

[裝置清單與指定裝置登出](docs/architecture/auth-06a4a-devices-http.md)：依 JWT 隔離、分頁及遠端撤銷，不回傳裝置憑證。

## AUTH-06a4b1 Google 帳號連結 HTTP 預覽

[Email 帳號新增 Google 登入](docs/architecture/auth-06a4b1-google-link-http.md)：密碼重新驗證、獨立 OAuth 回呼及連結後重新登入。

## AUTH-06a4b2 Email 帳號連結 HTTP 預覽

[Google 帳號新增 Email 登入](docs/architecture/auth-06a4b2-email-link-http.md)：獨立 OAuth 回呼、TLS 信箱驗證、保留帳號與撤銷舊 Session。

## AUTH-06a4b3 解除登入連結 HTTP 預覽

[解除 Email 或 Google 登入方式](docs/architecture/auth-06a4b3-unlink-http.md)：驗證保留身分、禁止移除最後登入方式、保留收藏及重新登入。

## AUTH-06b1 Native Session 基礎

[React Native API Client 與 Session 管理](docs/architecture/auth-06b1-native-session.md)：SecureStore、序列化更新與伺服器綁定；尚未接入 Demo 畫面或收藏同步。

## AUTH-06b2 Mobile Email 登入測試介面

[獨立登入測試模式](docs/architecture/auth-06b2-email-ui.md)：指定 HTTPS 測試 API、登入恢復、受邀啟用、密碼重設及登出。預設 Demo 不變，測試模式停用 Demo 收藏與分享保存；尚未啟用正式部署。

## AUTH-06b3a Mobile Google 登入核心

[Google Relay Client](docs/architecture/auth-06b3a-google-client.md)：私密短效 OAuth 交易、固定瀏覽器 URL、一次性兌換與 Session 建立；原生安全亂數與瀏覽器介面仍待整合。

## AUTH-06b3b Mobile Google 登入測試介面

[原生 Google 登入預覽](docs/architecture/auth-06b3b-google-ui.md)：系統瀏覽器、Expo Crypto 安全亂數、固定 App 回呼及手動完成授權；私人邀請制，仍待實際 Google 與真機驗收。

## AUTH-06b4a Mobile 裝置管理

[登入裝置管理預覽](docs/architecture/auth-06b4a-device-ui.md)：分頁、目前裝置辨識及確認後遠端登出，沿用私人登入測試模式。

## AUTH-06b4b1 Mobile 新增 Google 登入方式

[Google 帳號連結預覽](docs/architecture/auth-06b4b1-google-link-ui.md)：Email 密碼重新驗證、獨立 OAuth Relay、連結後重新登入，正式部署仍關閉。

## AUTH-06b4b2 Mobile 新增 Email 登入方式

[Email 帳號連結預覽](docs/architecture/auth-06b4b2-email-link-ui.md)：原 Google 身分驗證、信箱驗證、設定密碼與重新登入。

## AUTH-06b4c1 Mobile 解除 Google 登入方式

[解除 Google 連結預覽](docs/architecture/auth-06b4c1-google-unlink-ui.md)：保留 Email 密碼驗證、明確確認、所有舊 Session 撤銷及重新登入。

## AUTH-06b4c2 Mobile 解除 Email 登入方式

[解除 Email 連結預覽](docs/architecture/auth-06b4c2-email-unlink-ui.md)：保留 Google 身分驗證、專用 OAuth Relay、確認解除及重新登入。

## AUTH-06b4c3a 密碼變更 HTTP 預覽

[密碼變更 API](docs/architecture/auth-06b4c3a-password-change-http.md)：登入後驗證原密碼、交易式更新、撤銷所有舊 Session，僅測試環境。

## AUTH-06b4c3b Mobile 密碼管理

[登入後修改密碼預覽](docs/architecture/auth-06b4c3b-password-change-ui.md)：原密碼、新密碼確認、所有舊 Session 撤銷及重新登入。

## AUTH-06c1 Mobile 帳號隔離 SQLite

[帳號專屬離線佇列](docs/architecture/auth-06c1-account-storage.md)：HTTPS 來源與 User ID 雙重隔離、保留 Demo，尚未接入 UI／同步。

## AUTH-06c2 Session 綁定與收藏同步基礎

[帳號專屬同步](docs/architecture/auth-06c2-account-sync.md)：逐筆 Session 核對、明確手動同步、舊帳號資料不誤傳；尚未接入 UI。

## AUTH-06c3 Mobile 帳號收藏介面

[本機收藏介面](docs/architecture/auth-06c3-account-collection-ui.md)：登入後本機列表、手動保存與同步、原始網址跳轉；尚未下載其他裝置收藏或接入正式分享。

## AUTH-06c4 帳號專屬系統分享

[系統分享保存](docs/architecture/auth-06c4-account-share.md)：明確確認帳號後寫入本機佇列，不自動同步；真機驗收待完成。

## AUTH-06c5a 帳號切換與畫面競態防護

[帳號生命週期防護](docs/architecture/auth-06c5a-account-lifecycle.md)：過期 Session、畫面焦點、裝置操作與分享部分寫入測試。

## AUTH-06c5b1 跨裝置收藏下載基礎

[帳號收藏下載](docs/architecture/auth-06c5b1-account-download.md)：最近 100 筆唯讀下載、保留本機待傳資料；完整分頁與 UI 尚未接入。

## AUTH-06c5b2 收藏游標分頁

[跨裝置收藏分頁](docs/architecture/auth-06c5b2-bookmark-pagination.md)：帳號專屬 Cursor、每批 500 筆及可續接下載，UI 尚未接入。

## AUTH-06c5b3 Mobile 跨裝置收藏操作

[手動雙向同步介面](docs/architecture/auth-06c5b3-account-sync-ui.md)：上傳、下載、續接與安全批次回饋；真機驗收待完成。

## AUTH-07a1 Web 瀏覽器安全基礎

[Web Cookie 與 CSRF](docs/architecture/auth-07a1-web-session.md)：伺服器端預覽 Session、嚴格 Origin 檢查；尚未建立 Nuxt 應用程式或開放 Web 路由。

## AUTH-07a2 Web BFF 認證傳輸

[Web BFF 安全傳輸](docs/architecture/auth-07a2-web-bff.md)：固定 HTTPS API、伺服器端 Email 登入與 Session 更新／登出核心；尚未接入 Nuxt HTTP 路由。

## AUTH-07b1 Nuxt Web 預覽

[Nuxt 登入預覽與鎖檔建置](docs/architecture/auth-07b1-nuxt-preview.md)：獨立 Web npm 套件、固定登入路由及 Email 介面；待 CI 產生並提交鎖檔，正式部署尚未開放。

## AUTH-07b2 Nuxt 固定依賴建置

Web 專屬 `apps/web/package-lock.json` 已由 CI 候選鎖檔核對 SHA-256 後提交；僅使用 `npm ci` 安裝，保留 API/Mobile 根鎖檔不變。Nuxt 4.7.1 需要 Node 22.22.3 以上的 22.x 或其支援的較新版本。HTTP smoke 驗證仍待本次 CI。

## AUTH-07c Web 私人邀請及密碼重設

[私人邀請／密碼重設預覽](docs/architecture/auth-07c-web-enrollment.md)：固定 BFF 路由、受邀啟用及郵件重設介面；正式部署與實際瀏覽器驗收待完成。

## AUTH-07d2 Web Google 後端 Profile

[獨立 Web OAuth 預覽](docs/architecture/auth-07d2-web-google-backend.md)：獨立設定、固定 BFF API 及 Native/Profile 隔離，尚未開放 Web Callback。

## AUTH-07d3 Web Google 登入預覽

[Web Google Callback 與 BFF](docs/architecture/auth-07d3-web-google-ui.md)：兩段式同源登入完成、獨立暫存 Cookie；真實 Google/HTTPS 驗收尚未完成。

## AUTH-07e Web 收藏管理預覽

[Web 收藏列表與新增](docs/architecture/auth-07e-web-bookmarks.md)：固定 BFF 路由、帳號綁定 CSRF、手動分頁及去重；正式部署待驗收。

## AUTH-07f1 Web 帳號安全

[登入裝置與密碼管理](docs/architecture/auth-07f1-web-security.md)：裝置分頁、撤銷、全部登出、密碼變更；帳號連結管理與正式驗收待完成。

## AUTH-07f2a Web 解除 Google 連結

[保留 Email 密碼驗證](docs/architecture/auth-07f2a-web-unlink-google.md)：獨立 Web 端點與 Session 撤銷；其餘 OAuth 連結流程待開發。

## AUTH-07f2b1 Web Google 帳號連結後端

[獨立 Google 連結 Profile](docs/architecture/auth-07f2b1-web-google-link-backend.md)：密碼重驗證與固定直接交換端點，Web Callback 和 UI 尚待整合。

## AUTH-07f2b2 Web Google 連結介面

[Web 專用 Google 連結 Callback](docs/architecture/auth-07f2b2-web-google-link-ui.md)：獨立 Cookie、原 Session 綁定、手動完成授權；實際 Google 與 HTTPS 驗收待完成。

## AUTH-07f2c1 Web Email 連結後端

[獨立 Email 連結 Profile](docs/architecture/auth-07f2c1-web-email-link-backend.md)：Google 身分重驗證、TLS 郵件驗證與精確 Session 綁定；Web UI 尚待整合。

## AUTH-07f2c2 Web Email 連結介面

[Web Email 連結與郵件驗證](docs/architecture/auth-07f2c2-web-email-link-ui.md)：獨立 Callback、原 Session 綁定及手動驗證；真實 Google／郵件驗收尚待完成。

## AUTH-07f2d1 Web 解除 Email 連結後端

[保留 Google 身分重驗證](docs/architecture/auth-07f2d1-web-unlink-email-backend.md)：獨立 Web Profile、原帳號保留及 Session 撤銷；Callback 與介面待整合。

## AUTH-07f2d2 Web 解除 Email 連結介面

[原 Google 身分重新驗證](docs/architecture/auth-07f2d2-web-unlink-email-ui.md)：獨立 Callback、精確 Session 綁定與手動解除；完整整合驗收尚待完成。

## AUTH-07g1 Web Session 整合防護

[跨分頁與授權生命週期](docs/architecture/auth-07g1-web-session-lifecycle.md)：舊授權失效、分頁通知及 Web Locks；實際 HTTPS 瀏覽器驗收待完成。

## AUTH-07g2 HTTPS 瀏覽器驗收

[Chromium 整合測試](docs/architecture/auth-07g2-web-browser-integration.md)：既有 CI 增加真實瀏覽器、TLS Cookie、分頁同步及模擬 OAuth 導航驗收。

## AUTH-07g3 跨平台一致性驗收

[共用帳號與收藏整合測試](docs/architecture/auth-07g3-cross-platform.md)：Native Auth Client 與 Web BFF 共用真實 TLS API、PostgreSQL、Redis；實機及正式部署仍待驗收。

## AUTH-08a 私人正式部署基礎（尚未啟用）

[正式部署設定預檢與 Web Image](docs/architecture/auth-08a-private-deployment-preflight.md)：獨立正式設定契約與非 root Web Docker image，仍禁止將 Demo／測試登入模式對外公開。

## AUTH-08b 正式 API Runtime（僅 loopback）

[獨立 private 模式](docs/architecture/auth-08b-private-runtime.md)：正式 JWT／OAuth／Redis 命名空間、共享設定驗證與拒絕降級；尚未接上正式 Web／Gateway，禁止直接公開部署。

## AUTH-08c1 私人 Docker Compose（隔離測試）

[獨立資料卷與 Redis ACL](docs/architecture/auth-08c1-private-compose.md)：不映射主機連接埠，正向正式 Runtime 驗收；尚無對外 Gateway，請勿用於實際部署。

## AUTH-08c2 Caddy HTTPS Gateway（僅 Native API，尚未正式部署）

[可信代理及 HTTPS 入口](docs/architecture/auth-08c2-private-gateway.md)：獨立 Gateway overlay、預設 loopback host port、Native 路由白名單及代理 IP 驗證，Web 暫停用。

## AUTH-08c3 正式 Web BFF（隔離驗收）

[獨立 Web 模式與可信 BFF](docs/architecture/auth-08c3-private-web.md)：固定內部 API、原生與 Web 入口隔離、HTTPS Cookie／CSRF 及私人帳號；正式部署仍待完整驗收。

## AUTH-08d 正式管理員 CLI

[私人邀請、帳號核准與 Session 撤銷操作](docs/architecture/auth-08d-private-operator.md)：正式環境專用操作入口、單一帳號查詢及獨立撤銷稽核；正式部署仍待驗收。

## AUTH-08e1 PostgreSQL 備份與隔離還原

[備份、完整性驗證與還原演練](docs/architecture/auth-08e1-private-backup.md)：正式資料庫唯讀備份，僅於無網路臨時容器還原；不提供覆蓋正式資料庫或自動刪除備份。

## AUTH-08e2 定期備份及保留政策

[主機排程與非破壞性輪替](docs/architecture/auth-08e2-private-maintenance.md)：每日備份、至少 7 份且保留最近 30 天、唯讀輪替計畫及明確操作的隔離搬移；不自動刪除。

## AUTH-08e3 災難復原隔離演練

[災難復原安全防護及更新手冊](docs/architecture/auth-08e3-private-recovery.md)：在獨立還原副本撤銷舊授權、停權帳號並保留持久資料；不提供正式資料庫覆蓋或自動回退。

## AUTH-08f1 正式部署統一入口

[設定產生、預檢與 Compose 操作](docs/architecture/auth-08f1-private-deploy.md)：固定私人專案、預設 loopback、不覆蓋密鑰、不自動公開部署；真實環境驗收仍待完成。

## AUTH-08f2 DNS、HTTPS 與網路診斷

[唯讀主機網路預檢](docs/architecture/auth-08f2-private-network.md)：檢查 Docker/VPN 路由重疊、DNS 及明確啟用的匿名 HTTPS 探測；不自動公開服務。

## AUTH-08f3 Mobile 私人正式模式

[正式 App 設定與本機資料隔離](docs/architecture/auth-08f3-native-private.md)：獨立 HTTPS 建置設定、SecureStore／SQLite 與測試模式分離；未進行正式簽署或實機驗收。

## AUTH-08f4 私人 Mobile 建置與驗收準備

[正式 App 識別碼、production bundle 檢查與私人安裝手冊](docs/architecture/auth-08f4-private-mobile-release.md)：本機 CNG 準備、Android/iOS 簽署及正式部署驗收；尚無已簽署正式安裝包。

## AUTH-08f5 私人部署整合驗收

[唯讀整合驗收與去識別報告](docs/architecture/auth-08f5-private-acceptance.md)：固定 Compose 服務狀態、連接埠、公開設定一致性、路由、DNS 與選用匿名 HTTPS；不啟動或修改服務，正式驗收仍需人工證據。

## SOURCE-01a 來源 Resolver 與能力矩陣

[離線來源分類及擷取規劃](docs/architecture/source-01a-resolver.md)：辨識一般 HTTPS 網頁與社群平台、區分首次擷取及逐次重抓授權、各階段初始覆蓋及使用者補充資料備援；沒有啟用網路擷取、快照或 AI。

## SOURCE-01b 單次內容擷取授權

[帳號／Session／收藏／用途／階段綁定](docs/architecture/source-01b-capture-grants.md)：內部短效一次性授權核心，拒絕重播及跨帳號操作；尚未接上 HTTP、外部擷取或背景 Worker。

## SOURCE-01c 公開網頁 HTTPS 安全傳輸

[DNS/IP 驗證、固定連線地址、TLS、同源轉址及資源限制](docs/architecture/source-01c-https.md)：內部安全傳輸元件與離線 fixture，尚未接入外部內容擷取或正式 Worker。

## 暫停 iOS 開發期間的 CI

Native QA 的 PR/push、自動 `development` 與手動 `all` 只選擇 Android 檢查；`ios-simulator` 僅供使用者明確要求的手動驗證。一般 CI 的 private production JS 匯出只執行 Android。保留 Expo 共用設定及離線相容性測試，不修改 iOS 原生實作。

## SOURCE-02a 一般網頁文章與 Metadata

[離線 UTF-8 HTML / 純文字解析](docs/architecture/source-02a-article.md)：固定 HTML Parser、保守語意本文選擇、來源 Metadata、無證據不推測及資源限制。尚未啟用外部擷取、資料庫保存或 AI。

## SOURCE-02b 內部文章擷取協調器

[一次性授權、安全 HTTPS、來源權利與 UTF-8 Parser 整合](docs/architecture/source-02b-web-capture.md)：離線整合 fixture；未啟用正式擷取、快照、AI 或背景工作。

## SOURCE-03a 私人內容快照 Schema

[PostgreSQL 快照版本、權利依據、期限與複合收藏所有權約束](docs/architecture/source-03a-snapshots.md)：migration 023 及隔離資料庫測試；尚無正式保存或讀取服務，不會自動保存網頁。

## SOURCE-03b1 私人快照保存前置層

[獨立保存權利政策與記憶體 draft](docs/architecture/source-03b1-snapshot-draft.md)：綁定真實擷取內容、來源與帳號，限制保存期限；不啟用資料庫 writer、公開 API 或 AI。

## SOURCE-03b2 內部交易式快照寫入

[交易、即時授權、冪等與正式啟用門檻](docs/architecture/source-03b2-snapshot-writer.md)：未接線的內部 writer 與離線測試，不啟用正式保存、讀取 API 或 AI。

## SOURCE-03b3 PostgreSQL 快照寫入整合驗證

[真實資料庫、併發去重與 Session 撤銷競態](docs/architecture/source-03b3-postgresql-integration.md)：僅在 disposable CI 執行，保留正式 Writer 停用。

## SOURCE-03c1 私人快照單筆讀取

[即時 Session、owner ACL、獨立讀取權利與過期拒讀](docs/architecture/source-03c1-snapshot-reader.md)：內部 Reader 與 disposable PostgreSQL 整合測試；不啟用 HTTP、分享或 AI。

## SOURCE-03c2 私人快照版本列表

[權利過濾、精確 Keyset Pagination 與游標隔離](docs/architecture/source-03c2-snapshot-pagination.md)：內部版本列表與真實 PostgreSQL CI，正式端點仍未啟用。

## SOURCE-03d1 私人快照到期清除

[批次清除、交易鎖與保存期限](docs/architecture/source-03d1-snapshot-retention.md)：內部 maintenance core 與 disposable PostgreSQL CI；正式排程尚未啟用。

## SOURCE-03d2a 持久化來源保存權利

[權利紀錄、不可逆撤銷與來源版本隔離](docs/architecture/source-03d2a-storage-rights.md)：Migration 024 與初次／重複 migration 約束測試；尚未接線正式權利 provider。

## SOURCE-03d2b 資料庫權利政策

[持久權利查核、交易鎖定及私人讀取](docs/architecture/source-03d2b-database-rights-policy.md)：內部 Capture/Writer/Reader/Lister 組合與真實 PostgreSQL 權利政策測試；未啟用正式入口。

## SOURCE-03d2c1 權利核准與撤銷交易

[可信核准、不可逆撤銷及原子清除](docs/architecture/source-03d2c1-rights-administration.md)：內部管理核心與 PostgreSQL 併發測試，正式操作者入口尚未啟用。

## SOURCE-03d2c2 快照來源追溯

[獨立最終 URL 雜湊、權利綁定與舊資料拒讀](docs/architecture/source-03d2c2-snapshot-provenance.md)：Migration 025、Writer/Reader/Lister 與 PostgreSQL 整合測試；不回填舊快照，正式服務仍停用。

## SOURCE-03d3a 撤銷持久化與分批清除

[先持久化撤銷、後分批清除](docs/architecture/source-03d3a-deferred-revocation-purge.md)：取代同步全量刪除，清除失敗不復活權利；自動排程尚未啟用。

## SOURCE-03d3b 快照維護 Worker

[選用 Compose 維護服務、退避重試及停止流程](docs/architecture/source-03d3b-snapshot-maintenance-worker.md)：預設停用；僅在備份與部署檢查後由操作者啟用。

## SOURCE-03e1 還原隔離門檻

[備份還原安全封鎖與來源權利保護](docs/architecture/source-03e1-restore-quarantine.md)：Migration 026 與持久化權利政策整合；真正的隔離還原工具仍待 SOURCE-03e2，禁止直接對正式 DB 設置 quarantine。

## SOURCE-03e2 隔離備份與還原

[備份工具、SHA-256 驗證及隔離還原](docs/architecture/source-03e2-isolated-backup-restore.md)：產出隔離復原檔案，並非正式可部署資料庫；不自動恢復文章保存權利。

## SOURCE-04a1 維護服務最小權限

[獨立維護角色、受限清除函式與部署前置設定](docs/architecture/source-04a1-maintenance-least-privilege.md)：維護 Worker 不再使用管理者帳號；啟用前需配置獨立密碼，API runtime 權限分離仍待完成。

## SOURCE-04a2a API Runtime 角色基準

[API 專用角色與權限白名單](docs/architecture/source-04a2a-api-runtime-role.md)：Migration 028 建立預設 NOLOGIN 的受限角色，CI 暫時登入驗證；正式 API 連線切換與 operator 隔離仍待完成。

## SOURCE-04a2b 私人 API 憑證與 Operator 分離

[私人 runtime 配置、資料庫角色啟動檢查及獨立 Operator](docs/architecture/source-04a2b-private-runtime-operator.md)：原本的 legacy 配置已由 SOURCE-04a2c 私人 Compose 切換取代。

## SOURCE-04a2c 私人部署 Runtime 權限切換

[API 憑證隔離、部署工具與升級前置檢查](docs/architecture/source-04a2c-private-compose-cutover.md)：新版私人 Compose 必須配置獨立 `PRIVATE_API_DB_PASSWORD`，不再將管理者密碼注入 API 容器；尚未進行正式主機部署。

## SOURCE-04b1 NestJS 來源擷取內部服務

[來源規劃、內部擷取協調及預設拒絕](docs/architecture/source-04b1-source-runtime.md)：接上正式私人 Runtime 的 JWT 與收藏 ACL；未配置可信來源權利政策，故正式網路擷取、持久快照、AI 與 HTTP route 仍停用。

## SOURCE-04b2a 持久化擷取任務意圖

[短效入列、重送去重、配額及權限邊界](docs/architecture/source-04b2a-capture-intent-queue.md)：任務只保存必要識別碼及雜湊，不保存 Token；僅 AWAITING_POLICY，不開啟 Worker 或外網擷取。

## SOURCE-04b2b 離線審查 Worker 租約

[原子領取、租約檢查與隔離復原](docs/architecture/source-04b2b-offline-review-leases.md)：預設 NOLOGIN 的專用角色只可領取與拒絕離線審查任務；過期租約不重新派送，隔離復原清除所有任務。尚未開啟外網 Worker。

## SOURCE-04b2c 獨立離線審查 Worker

[專用容器、隔離網路及受限角色](docs/architecture/source-04b2c-isolated-review-worker.md)：opt-in deny-only 模式只供離線任務生命週期驗證，不可用於正式使用者擷取；沒有外網擷取能力。

## SOURCE-04b2d1 短暫來源讀取權利證據

[精確來源、轉址權利與受限角色](docs/architecture/source-04b2d1-transient-read-evidence.md)：讀取權利證據與實際外網擷取、永久儲存及 AI 授權分離，預設仍不允許對外擷取。

## SOURCE-04b2d2a 來源讀取權利管理

[獨立核發與撤銷、交易式任務取消](docs/architecture/source-04b2d2a-read-evidence-administration.md)：受限管理角色僅能核發及撤銷讀取證據，正式權利驗證來源與擷取執行授權尚待完成。

## SOURCE-04b2d2b 擷取專用租約

[獨立 FETCH_LEASE、每跳權利重驗及取消](docs/architecture/source-04b2d2b-fetch-reservation.md)：只建立受限執行預約，networkEnabled=false；尚未接入正式外網傳輸。

## SOURCE-04b2d3a 租約與安全 HTTPS 傳輸驗證

[每跳授權、逾期取消、受控傳輸驗證](docs/architecture/source-04b2d3a-egress-validation.md)：真實 PostgreSQL 租約配合合成 DNS/HTTPS 測試，仍不啟用正式對外擷取或文章保存。

## SOURCE-04b2d3b 真實 TLS Socket 安全驗證

[固定 IP、憑證與 HTTP 送出前的 Socket 驗證](docs/architecture/source-04b2d3b-real-tls-validation.md)：以無外網的 Linux namespace 測試真實 TLS；正式擷取及 Docker Egress 尚未開放。

## SOURCE-04b2d3c Egress 核心防火牆

[靜態來源 IP、預設拒絕與隔離封包測試](docs/architecture/source-04b2d3c-egress-firewall.md)：只允許指定公開 IPv4 的 TCP 443；尚未部署正式 Docker Egress 或啟用文章擷取。

## SOURCE-04b2d3d Docker Egress 隔離驗證

[獨立驗證映像、非特權容器與真實 TLS 防火牆測試](docs/architecture/source-04b2d3d-docker-egress-validation.md)：僅在 CI disposable Docker namespace 驗證，未啟用正式擷取或修改正式 Compose。

## SOURCE-04b2d3e Broker / Egress IPC

[私有管道、逐步授權與短效驗證協定](docs/architecture/source-04b2d3e-egress-ipc.md)：資料庫憑證留在 Broker，Egress 只接收短效 URL 授權與回傳驗證結果；正式跨容器啟動與對外擷取仍停用。

## SOURCE-04b2d3f 跨容器 IPC 驗證

[隔離 Broker、Egress、私有管道與啟動管理](docs/architecture/source-04b2d3f-cross-container-ipc.md)：CI 合成任務透過真實 Docker IPC 與隔離 TLS 驗證允許、拒絕及斷線；未開放正式外網擷取。

## SOURCE-04b2d3g 真實資料庫至隔離 Egress

[真實 PostgreSQL 租約、跨容器 IPC 與 TLS 端對端驗證](docs/architecture/source-04b2d3g-postgres-egress.md)：CI 專用臨時資料庫、固定來源及受限角色；不開放正式擷取或內容保存。

## SOURCE-04b3 任務結果與有限重試

[獨立驗證終態、最多三次執行與權利撤銷取消](docs/architecture/source-04b3-fetch-outcomes.md)：僅內部驗證模式；VALIDATED 不代表文章已保存，正式擷取仍停用。

## SOURCE-04b4a 文章快照與版本保存交易

[原子化快照、精確保存權與版本去重](docs/architecture/source-04b4a-snapshot-transaction.md)：受限角色的租約保存交易，尚未開放跨容器正文傳輸或正式文章擷取。

## SOURCE-04b4b 跨容器文章快照傳輸

[有界 IPC、內容指紋與保存交易](docs/architecture/source-04b4b-snapshot-ipc.md)：隔離 TLS 容器至受限 PostgreSQL Broker 的選用快照模式，尚未啟用正式擷取服務。

## SOURCE-04c 私有來源 API

[文章擷取任務、進度、版本及正文 API](docs/api/source-private.md)：僅私有 runtime bearer API，無正式對外擷取 Worker 或 Web BFF 啟用。

## SOURCE-04d Web 文章閱讀

[私人 Web BFF、擷取任務及文章版本面板](docs/architecture/source-04d-web-reader.md)：Cookie/CSRF、純文字正文、手動進度查詢；正式擷取服務尚未啟用。

## SOURCE-04e Android 文章閱讀

[已同步收藏、私人文章版本與原生閱讀面板](docs/architecture/source-04e-android-reader.md)：僅 Android 私人模式、純文字閱讀、手動擷取及進度查詢；正文不保存於手機資料庫。

## SOURCE-04f AI 文章分析核心

[獨立分析授權、結構化摘要與本機模型相容介面](docs/architecture/source-04f-ai-analysis.md)：單次授權、暫態結果、測試用 loopback provider，尚未開放正式模型或分析 API。

## SOURCE-04g 私人 AI 分析版本

[分析保存交易、獨立授權與查詢 API](docs/architecture/source-04g-ai-results.md)：受限管理角色、原文版本綁定、去重及撤銷；正式模型與授權操作介面尚未開放。

## SOURCE-04h Web 與 Android AI 分析閱讀

[私人 AI 摘要、原文證據與模型版本切換](docs/architecture/source-04h-ai-reader.md)：讀取既有分析結果；尚未啟用使用者自行發動正式 AI 推論。

## SOURCE-04i AI 分析任務

[使用者同意、獨立審核、單次 Worker 領取與原子保存](docs/architecture/source-04i-ai-jobs.md)：私人 API 與本機模型協定測試；正式 Worker 尚未啟用。

## SOURCE-04j Web 與 Android AI 分析任務

[模型識別名稱、雙重同意、分析提交及進度查詢](docs/architecture/source-04j-ai-job-ui.md)：正式模型及 Worker 部署仍待完成。

## SOURCE-04k-001 AI 任務佇列保留

[AI 任務過期清理規格](docs/architecture/source-04k-ai-job-maintenance.md)：只刪除逾期超過 1 小時的分析任務回條，以受限的 snapshot-maintenance 角色分批執行；不會刪除 AI 分析成果，也不會自動啟動 AI 模型。CI 僅驗證一次性測試資料庫；正式部署與監控仍待完成。iOS 保持暫停。

## SOURCE-04l-001 AI Worker 調度核心

[調度核心規格](docs/architecture/source-04l-ai-worker-scheduler.md)：循序呼叫既有單次 Worker，限制調度間隔及失敗退避，支援停止與匿名結果日誌。尚未啟用正式服務、遠端 GPU 連線或自動授權；iOS 保持暫停。

## SOURCE-04m-001 AI Worker 獨立啟動程序

[啟動與權限檢查規格](docs/architecture/source-04m-ai-worker-runner.md)：獨立 CLI 支援授權檢查、單次和持續調度；目前僅允許 loopback 模型且未部署正式服務。

## SOURCE-04n-001 AI Worker Docker Compose

[獨立容器與專屬憑證](docs/architecture/source-04n-ai-worker-compose.md)：預設停用的 source-ai profile、內部網路及受限資料庫角色；尚無模型橋接，不應啟用正式推論。

## SOURCE-04o-001 AI 模型可用性檢查

[模型清單與任務領取閘門](docs/architecture/source-04o-model-readiness.md)：模型不可達時不領取新任務；仍未開放遠端 GPU 連線。

## SOURCE-04p-001 GPU 安全通訊核心

[固定私有端點與雙向 TLS](docs/architecture/source-04p-model-tls-transport.md)：通訊介面及測試，尚未啟用正式 GPU 連線。

## SOURCE-04q-001 AI Worker mTLS 啟動設定

[雙模式與憑證檔案檢查](docs/architecture/source-04q-worker-mtls-config.md)：新增明確的 private-mtls 啟動模式；正式 Compose 網路及 GPU Proxy 尚未啟用。

## SOURCE-04r-001 GPU Docker 部署設定

[明確啟用的 GPU Compose Overlay](docs/architecture/source-04r-gpu-compose-overlay.md)：唯讀憑證掛載與獨立通訊網路；正式防火牆、GPU Proxy 及真機驗收尚未完成。

## SOURCE-04s-001 GPU Reverse Proxy

[雙向 TLS 反向代理核心](docs/architecture/source-04s-gpu-reverse-proxy.md)：限制固定模型 API 與客戶端憑證；尚未安裝正式服務。

## SOURCE-04t-001 GPU 離線憑證簽發

[離線 CA 與分離憑證工具](docs/architecture/source-04t-gpu-pki.md)：專屬用途、SAN、期限與指紋；不會自動部署正式憑證。

## SOURCE-04u-001 GPU systemd 服務配置

[低權限服務與啟動檢查](docs/architecture/source-04u-gpu-systemd.md)：尚未安裝或啟用正式服務。

## SOURCE-04v-001 GPU 離線安裝組件

[安全預備安裝組件](docs/architecture/source-04v-gpu-install-bundle.md)：不修改系統、不啟用服務；正式安裝與防火牆仍待驗證。

## SOURCE-04w-001 GPU 安裝組件獨立驗證

[可信程式碼比對與唯讀驗證](docs/architecture/source-04w-gpu-install-verification.md)：正式安裝與主機衝突檢查尚未完成。

## SOURCE-04x-001 GPU 主機唯讀部署前檢查

[主機環境與衝突檢查](docs/architecture/source-04x-gpu-host-preflight.md)：不修改主機、不啟用服務；正式安裝與防火牆仍待驗證。

## SOURCE-04y-001 GPU 未啟用安裝程序

[首次安裝與檔案復原](docs/architecture/source-04y-gpu-install-disabled.md)：待可信快照交接、主機實測及防火牆驗收，不得提前正式啟用。

## SOURCE-04z-001 GPU Root Snapshot 安全交接

[使用者安裝組件至 root-owned snapshot](docs/architecture/source-04z-gpu-root-snapshot.md)：需人工核對 manifest SHA-256；不執行正式安裝或啟用服務。

## SOURCE-04AA-001 GPU Root 安裝隔離驗收

[隔離容器內的真實 root 安裝、帳號與檔案權限驗收](docs/architecture/source-04aa-gpu-root-install-acceptance.md)：不啟動 systemd、不修改防火牆、不連接正式 GPU 主機。

## SOURCE-04AB-001 GPU systemd 實際生命週期與 mTLS 驗收

[Ubuntu 24.04 原生 systemd PID 1、服務啟停與雙向 TLS 實測](docs/architecture/source-04ab-gpu-systemd-lifecycle.md)：僅在一次性 GitHub-hosted VM 執行，不部署到正式 GPU 主機。

## SOURCE-04AC-001 GPU 專用防火牆規則

[唯讀 nftables ingress 規則產生與隔離實測](docs/architecture/source-04ac-gpu-firewall-policy.md)：尚未套用正式主機；需確認實際來源 IP、網路介面、既有服務與防火牆相容性。

## SOURCE-04AC-002 GPU 主機防火牆唯讀衝突檢查

[檢查 nftables、UFW、firewalld、iptables、Docker Port 與路由](docs/architecture/source-04ac-gpu-firewall-audit.md)：只讀、不套用規則；正式主機安裝仍須人工審核。

## SOURCE-04AC-003 GPU 防火牆原子部署與復原

[明確核准、nftables 原子套用、狀態日誌及防漂移回復](docs/architecture/source-04ac-gpu-firewall-transaction.md)：僅管理專用 `inet source_ai_gpu` table；CI 僅在隔離 Network Namespace 驗收，不會套用至正式 GPU 主機；開機持久化尚未啟用。

## SOURCE-04AC-004 GPU 防火牆手動還原

已核准的防火牆交易可在重開機後透過 `--restore` 手動重建專用規則；不安裝或啟用開機自動套用服務。詳見 `docs/architecture/source-04ac-gpu-firewall-transaction.md`。

 
## SOURCE-04AC-005 GPU 防火牆開機還原服務（預設停用）

[選用 systemd oneshot 還原服務](docs/architecture/source-04ac-gpu-firewall-boot-service.md)：安裝程序只發布 unit，不執行 daemon-reload、enable 或 start；必須由操作者完成主機網路與防火牆審核後自行啟用。
