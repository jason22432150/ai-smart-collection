# AI 智慧收藏與社交共享 App｜完整需求與實作交接書

> **2026-12-03 開發範圍更新（優先於既有雙平台規格）：** 依使用者要求暫停 iOS 專屬功能、簽署、真機驗收及自動原生建置；目前僅推進 Android、Web、Backend。保留既有 iOS 程式、Expo Config Plugin、Share Extension、歷史驗收紀錄及手動 `ios-simulator` QA 入口。不將 iOS 列為當前 Android/Web 開發與發行阻擋條件，但不得宣稱 iOS 已驗收。共用程式仍維持跨平台架構，恢復 iOS 開發須由使用者明確指示。

> **2026-11-29 範圍更新（優先於舊規格）**：本 App 僅提供指定人員私人使用，不上架 App Store／Google Play，不支援 Sign in with Apple。保留 iOS／Android 與 Web。正式註冊需受邀或經管理者核准，禁止公開自助註冊；邀請／准入控制在正式登入開放前必須完成。使用者仍可自架或以合法私人安裝方式使用；iOS 簽署及分發限制另行驗證。

**版本：v1.9.1（v1.9 架構修訂；彙整對話 v1.0～v1.8）**  
**日期：2026-10-30**  
**用途：交付其他 AI Coding Agent／工程團隊作為需求基準**  
**狀態：規格草案已整合；React Native + Expo 已定案，分享功能仍待 PoC；尚未開發、未完成平台 API 授權測試**

> **交接指示（請 AI 實作者優先閱讀）**：依本文件的「已確定決策」執行；不要將計畫功能描述成已完成。先執行雙平台分享 PoC，通過驗收再建立完整 MVP。涉及平台擷取、第三方內容保存、留言 API、iOS Extension、付款政策與模型能力時，以官方現行文件及實測驗證。不得繞過平台登入限制、隨意擷取私人內容、擅自上網查證、洩漏私人附件或在無證據時編造 AI 摘要。未知細節採安全預設並以 ADR 記錄。

> **架構修訂（v1.9.1）**：Android/iOS 行動 App 統一使用 React Native + Expo。不預設使用 Quasar/Capacitor，也不預設自行編寫 Kotlin/Swift；原生分享接收須透過 Expo Development Build 實測。其餘既有需求保持不變。

## 1. 產品願景與核心問題

建立 Android／iOS 應用程式，讓使用者從 Instagram、Threads、YouTube、TikTok、Facebook、X、一般網頁等來源透過系統「分享」快速收藏 URL／文字／可分享附件。後端在授權與技術能力允許的範圍內取得原始內容，進行 **文章／貼文、圖片／影音、留言與回覆** 的分階段 AI 分析；產生可搜尋、可追溯證據的報告，讓使用者記得收藏原因、回顧內容、跳回原文、分享給指定好友，以及在後續透過 RAG 問答。目標是解決收藏分散、沒時間看、不記得為何收藏、搜尋困難、難以與親友共同整理。

**北極星指標**：收藏後 7／30 天重新使用率（閱讀、標為完成、實際行動或分享），不是總收藏量。

## 2. 已確定、不可自行變更的產品決策

| 面向 | 決定 |
|---|---|
| 客群 | 一般大眾優先，兼顧重度研究／知識收藏者 |
| 平台 | 當前 Android、Web；iOS 保留架構但暫停開發與發行驗收 |
| 收藏 | 從系統 Sharesheet 分享；不強迫分類；先保存，再背景 AI 分析；AI 失敗不能遺失收藏 |
| 原始來源 | 保留 URL，能開啟來源 App／網站；可用時支援影片時間戳 |
| 內容保存 | 以合法授權為前提，盡可能保留可保存的原始內容副本；未確認授權不可假定永久封存或可供好友轉用 |
| 登入 | Email、Google；同一使用者可安全綁定多登入身分 |
| AI 分析 | 文章／貼文、圖片／影音、留言區三層分析後整合；即使只有部分來源也能產生明確標示的部分報告 |
| AI 策略 | 智慧混合 L1 快速、L2 條件式、L3 手動深度分析；成本超出門檻須確認 |
| AI 模型 | **每一種 AI 任務可獨立指定 Provider、Model**；可設定自動路由、備援、API 金鑰來源及額度；MVP 後端先支援、進階使用者 UI Beta |
| 供應商 | 主流 OpenAI、Google Gemini、Anthropic Claude；架構可擴展 OpenAI-compatible／本地模型 |
| 額度 | 平台免費 Credits＋未來訂閱＋BYOK；預估、預留、執行、結算；不得超扣或靜默跨計費模式備援 |
| 社交首發 | 好友、指定分享與收件匣；**不推出公開動態**；後續共同清單、好友社交、公開探索 |
| RAG | 單篇問答、跨個人收藏問答、好友共同清單問答均列長期需求；按照權限分階段實作 |
| 外部知識 | 預設只用已授權收藏；外部搜尋／查證需使用者**逐次核准** |
| 過期更新 | **智慧提醒但不擅自上網**：只用現存日期／類型提示可能過期；使用者同意才能抓最新資料 |
| 部署 | 初期 Docker Compose 自架 API、Worker、DB、Redis、Object Storage；手機透過 HTTPS API 連線 |
| 行動框架 | **React Native + Expo 為已確定的 Android/iOS 跨平台架構**；TypeScript/TSX、Expo Router，需原生功能時使用 Expo Development Build；優先 Expo SDK 與 Config Plugins，不將 Kotlin/Swift 自訂模組列為預設方案；分享接收能力須先 PoC |

### 2.1 範圍與時間界線

「首次收藏內容擷取」和「日後查證最新資訊」是兩種不同授權。首次分享後可以依使用者允許的設定取得並分析當次內容；日後不能自行重抓新留言、重訪來源或搜尋網路。重新分析既有 Snapshot 也要與取得新 Snapshot 分開。通知中只能說「可能過期」，不能未查證就說「已失效」。

## 3. 分期交付（避免過度設計）

### M0｜最小垂直切片 PoC（優先）

以 React Native + Expo Development Build 建立 Android/iOS 分享接收 PoC：優先評估 Expo Sharing 及相容 Expo 套件／Config Plugins；驗證 URL／圖片／文字接收、離線暫存、送達自架 HTTPS API、資料庫保存、列表顯示及原連結跳轉。實測 Instagram／YouTube／Threads 與返回來源 App 的行為。若 iOS/Android 分享接收存在 Expo 能力缺口，先記錄限制、替代方案與驗收結果，**不得擅自改成 Kotlin/Swift 自訂模組或更換框架**。Expo Go 不得作為此原生功能的完整驗收環境。

### MVP｜私人收藏＋初步 AI＋好友指定分享

- Email／Google 身分登入，Session、帳號綁定與安全登出。
- 快速收藏 URL、文字、圖片；URL 正規化／重複檢查／離線佇列；原始連結開啟。
- 收藏原因（個人原始意圖不可被 AI 改寫）、備註、標籤、狀態、搜尋。
- 一般網頁及可讀貼文本文分析；授權圖片／有限影音；YouTube 官方可用留言樣本分析；IG/TikTok 失敗提示與截圖、貼文文字備援。
- 文章／影音／留言獨立分析狀態、來源覆蓋、整合摘要與可用證據。
- 後端 AI Task Router、至少兩個實際可用 Provider Adapter、模型能力驗證、成本記錄、額度控制；第三家 Provider 可逐步開啟，不能為達數量犧牲測試。
- 好友申請、接受／拒絕、指定分享、撤銷、封鎖與檢舉。
- 最小管理後台、資料刪除與匯出、備份、監控、錯誤處理。

### Beta｜智慧知識與合作

- 單篇／跨收藏 RAG（先單篇再跨篇）、Hybrid Search、證據引用、多輪問答。
- 共同清單、共同清單權限問答、智慧回顧、時效提醒。
- 使用者逐任務設定模型、備援與 BYOK Credential 管理。
- 逐次同意的外部搜尋查證，來源衝突、事實狀態、查證版本歷史。

### 後續正式版

訂閱付款、完整好友互動、公開收藏／動態探索（須先做好內容治理）、長影音深度研究、推薦、瀏覽器擴充、定期追蹤（若未來另獲持續授權）。

## 4. 使用者流程與 UI 規格

### 4.1 快速收藏

來源 App「分享」→ 選擇收藏 App → 原生快速收藏 UI（允許不填欄位）→ 存入本機可靠佇列→ 將內容及附件上傳 API → 回原 App → 後端非同步分析 → 收藏卡更新。網路離線時需說「已儲存於裝置，待同步」，**不得說已上雲**。失敗時保留原 URL 並提供「貼文字／附截圖」補救。

### 4.2 首發手機導航

底部分頁：首頁（回顧）、收藏、快速新增、搜尋、好友；頭像→帳號／Credits／AI 設定／隱私。收藏詳細頁：總覽、文章、影音、留言。四分頁未有資料時標明狀態與原因；原文跳轉永遠可見（URL 有效時）。

### 4.3 完整畫面清單（ID 可作為 Issue 與設計稿對應）

| 分組 | 畫面 | 階段 |
|---|---|---|
| Auth | 歡迎、Email 註冊登入、驗證／忘記密碼、Google 登入、首次授權 | MVP |
| 收藏 | 首頁、收藏列表／篩選、系統分享 Sheet、手動新增、詳細總覽、文章、影音、留言、補充附件、編輯、離線同步 | MVP |
| AI | 分析進度／錯誤、分析偏好、Credits、來源覆蓋提示 | MVP |
| 好友 | 好友列表／搜尋、邀請收件匣、指定分享、分享收件匣、撤銷、封鎖／檢舉 | MVP |
| 設定 | 個人資料、登入身分、Session、安全、資料匯出／刪除 | MVP |
| RAG | 單篇問答、跨收藏問答、來源證據視窗 | Beta |
| 社交協作 | 共同清單、成員及編輯權限、共同清單問答 | Beta |
| 外部查證 | 查證建議、查詢資料預覽、預算確認、查證結果、版本歷史 | Beta |
| 模型管理 | 各任務 Provider／Model 指定、備援、BYOK、安全測試 | Beta |
| Web | 登入、收藏管理、詳細報告、手動新增 | MVP |
| Admin | 佇列、解析失敗、成本、檢舉、審計、Provider 健康 | MVP 最小化 |

## 5. AI 內容取得與三層分析

### 5.1 平台 Resolver

接口概念：`resolve(input, consent, budget) → SourceSnapshot { metadata, text?, mediaAssets?, commentSample?, permissions, coverage, errors }`。

平台支援基準：公開普通網頁優先；YouTube 可依官方 API／允許的影片能力處理；Instagram、Threads、TikTok、Facebook、X 的任意貼文與留言**不保證**可讀；平台 API 的專業帳號授權不代表任意第三方貼文授權。官方平台政策、擷取和快取條款需逐平台記錄。必要時使用者主動提供文字、截圖或其有權處理的媒體。不可要求社群密碼或靠繞過登入、規避反爬防護作為主要產品方案。

### 5.2 分析 Pipeline

1. `METADATA`：平台、URL、作者／日期（可取得才記錄）、內容類型。
2. `ARTICLE`：主旨、段落重點、商品、景點、價格、事件、原文主張與資訊時效。
3. `IMAGE`：圖片理解、OCR、保留圖片來源證據；不能從單張圖聲稱已觀看完整影片。
4. `MEDIA`：合法可用字幕／語音／影格、時間戳、畫面與作者說明差異。
5. `COMMENTS`：取得樣本／取樣方法、作者回覆、常見疑問、心得、缺點、修正、爭議與時間變化。預設可先測試熱門 50＋最新 50 的混合樣本，但**不能當作統計代表性樣本**。
6. `SYNTHESIS`：最終統整報告，嚴格區分「原作者主張」、「網友心得」、「外部查證事實」。

每階段獨立的 `fetchStatus`、`analysisStatus`、`coverage`、`jobId`、`modelId`、`inputEvidence`、`cost`。支援部分完成；缺資料只能標為部分或無法分析，不能由 LLM 臆測填滿。

### 5.3 智慧混合模式

- L1 自動：文章、Metadata、短摘要、標籤、用途建議（不覆寫本人意圖）。
- L2 條件自動：小量圖片／短影片／可取得的留言、交叉摘要；須落在單筆 Credits 預算內。
- L3 手動：長影音、更多留言、深度分析、外部查證；先估價並取得同意。
- 若 Provider 僅支援文字，需明確區分「影片直接分析」與「將授權影片轉成逐字稿／影格後間接分析」。

## 6. 逐任務 AI 路由（v1.8 核心需求）

AI 功能至少含：文章、圖片、影片、語音轉文字、留言、綜合報告、分類標籤、用途建議、單篇問答、跨收藏問答、Embedding、外部查證、證據比對、智慧回顧。

**解析優先序**：單次 Task override → 使用者任務偏好 → 系統預設 → 明確允許的相容備援。每一步先驗證模型能力、當前授權、金鑰可用性、成本上限與資料目的地。不能跨 Provider 或由 BYOK 改用平台付費額度而不經核准。

路由設定包含：`taskType`、`provider`、`modelId`、`credentialMode(PLATFORM|BYOK)`、`fallbackPolicy`、`maxCredits`、`maxRetries`、`allowedInputModalities`。模型 Capability Registry 包括 text/image/video/audio/transcription/embedding/structuredOutput/toolCalling/webSearch/maxContextTokens。**能力以官方模型版本／實測為準，不硬編永遠有效的模型清單**。

每個子階段保存實際 `resolvedProvider`、`resolvedModel`、`routeVersion`、`promptVersion`、`tokenUsage`、`providerCharges`、`fallbackReason`。結果統一由 Zod／JSON Schema 驗證。

### 6.1 Credits／BYOK

建立 Wallet＋不可變 Ledger＋預留 Reservation＋Provider Usage Records。採整數最小單位，流程：估算→預留→執行→結算／退回。API 重試必須 Idempotent。點數不代表永遠固定 Token 數，模型費率應可版本化。外部搜尋、長影片及多輪工作需明示最高成本。BYOK 金鑰後端加密、可撤銷，前端絕不取得明文；使用者知悉將向哪家 Provider 傳輸資料。

## 7. RAG、證據與查證（Beta）

### 7.1 知識問答

模式 `BOOKMARK`（單篇）、`MY_LIBRARY`（跨收藏）、`COLLECTION`（共同清單）。Permission Resolver 先定義可檢索集合；PostgreSQL 全文搜尋＋pgvector 混合排序、必要時 Reranker；Knowledge Chunks 依文章段落、影片時間窗、留言討論串及私人備註區分，不只索引摘要。

引用的 `evidenceId` 只能是本次檢索中有權存取的證據，回答回傳前再次驗證。可用時連回文章段落／影片秒數／留言；不能精準跳轉就退回原文。無證據明確回答資料不足，不使用假的百分比可信度。

### 7.2 外部查證與時效提醒

系統僅用已有 Snapshot 的日期、內容種類和已知有效期推斷「可能過期」。不可定時或默默重新查外網。使用者點選查證後展示 **查詢意圖、將對外送出的資料、費用上限、有效期限** 並取得當次授權；Search Query Sanitizer 移除非必要私人資料。查證結果與舊資料並存，建立版本。

Claim 狀態：`SUPPORTED`、`REFUTED`、`CONFLICTING`、`INSUFFICIENT`、`NOT_CHECKED`。各主張記錄支持與反對證據、檢查日期、範圍和限制。辨別來源擅長驗證的類型：官方規格適合驗證標稱規格，獨立測試更適合驗證實際體驗。不可把留言數量或按讚數等同於真實性。

## 8. 社交與隱私規格

MVP 預設 PRIVATE；只有好友及指定分享，不提供公開 Timeline。`userIntent`、`personalNote` 和私人附件預設不可隨收藏可見性自動分享。分享有 `SUMMARY`／`ANALYSIS` Access Level；分享撤銷及封鎖後，服務端必須停止授權存取，也不得在 RAG／快取／歷史回答暴露受保護資料。

區分：**參照分享**（撤銷後無權再取）、**好友獨立轉存公開 URL**（可以保留自己合法建立的收藏，不可保留原擁有者的私人附件）。朋友已看過或截圖的資料無法被遠端撤回，UI 不得保證物理刪除。

必須支援帳號刪除、資料匯出、檢舉、封鎖、管理員稽核，以及依授權保存期限清理第三方原始資料。資料庫 ACL／必要時 PostgreSQL RLS 及欄位級投影並用，不能讓 LLM 自行決定權限。防 SSRF、惡意檔案、Prompt Injection、無限制轉址、意外流出 API Key。

## 9. 核心架構與程式碼目錄

**已確定**：React Native + Expo（手機；TypeScript/TSX、Expo Router、Development Build；優先 Expo SDK／Config Plugins，必要的原生缺口須先提出方案）；Nuxt 4（Web）；NestJS TypeScript Modular Monolith（API）；BullMQ Worker（背景分析）；PostgreSQL、Redis、S3-compatible Object Storage；Docker Compose；Beta 加 pgvector。

```
ai-smart-collection/
  apps/
    mobile/         # React Native + Expo（已確定）；Development Build 驗證分享
    web/            # Nuxt
    api/            # NestJS
    worker/         # BullMQ
  packages/
    shared-types/
    api-client/
    validation/
    ai-contracts/
    database/
  modules/
    share-receiver/ # 優先 Expo SDK／Config Plugin（依 PoC 結果選用）
  infra/
    compose.yaml
    compose.dev.yaml
    caddy/
    scripts/
  docs/
    prd/
    adr/
    api/
    database/
    qa/
```

### 9.1 部署服務

HTTPS Gateway/Caddy、NestJS API、Worker、PostgreSQL、Redis、S3 Storage、Nuxt Web、內網限定 Admin。DB/Redis 不暴露公網，管理介面透過 VPN／強制 MFA。手機不可能透過 Docker 內部服務名稱或其自身 `localhost` 連 API，真機需可達的 HTTPS Domain。儲存與資料庫均應進行還原演練。

## 10. 資料庫 Schema 基準（MVP）

主鍵 UUID，時間 `timestamptz`，多數業務記錄有 `created_at`／`updated_at`。必要表：

| 資料表 | 關鍵欄位／約束 |
|---|---|
| `users` | id, username UNIQUE, email, email_verified_at, status |
| `auth_identities` | user_id, provider(EMAIL/GOOGLE；APPLE 僅歷史 schema 相容保留), provider_subject; UNIQUE(provider, provider_subject); 密碼使用 Argon2id |
| `sessions` | user_id, refresh_token_hash, expires_at, revoked_at |
| `contents` | canonical_url UNIQUE, platform, source_content_id, content_type |
| `bookmarks` | owner_id, content_id, user_intent, personal_note, status, visibility(PRIVATE), deleted_at；未刪除同擁有者＋內容唯一 |
| `content_snapshots` | content_id, owner_user_id NULL, access_scope, capture_method, captured_at, source_published_at, fetch_status, rights_status, content_hash |
| `content_assets` | snapshot_id, owner_user_id, storage_key, type, mime, bytes, sha256, rights_status, retention_until |
| `analysis_jobs` | requester_id, snapshot_id, stage, status, coverage, requested/resolved model, route_version, cost_units, error_code |
| `analysis_artifacts` | job_id, artifact_type, result_json, schema_version, prompt_version, source_hash |
| `evidence_references` | artifact_id, source_type, source_locator, timestamp/offset/comment_id, access_policy |
| `friendships` | requester_id, addressee_id, status；雙向唯一＋不可對自己加好友 |
| `shares` | bookmark_id, sender_id, recipient_id, access_level, status, revoked_at |
| `blocks`,`reports`,`moderation_actions` | 封鎖、檢舉、審核稽核 |
| `credit_wallets`,`credit_ledger`,`credit_reservations`,`model_usage_records` | 整數額度、預留、結算、不可變操作紀錄、唯一冪等鍵 |
| `ai_providers`,`ai_models`,`ai_provider_credentials`,`ai_task_routes` | 多 Provider 能力、密鑰參照、各任務路由與備援 |

**Beta 才新增**：`collections`,`collection_members`,`collection_items`,`knowledge_chunks`,`embeddings`,`conversations`,`messages`,`answer_citations`,`verification_requests`,`verification_results`,`freshness_assessments`。

### 10.1 文字 ERD 摘要

`User 1:N Bookmark N:1 Content 1:N ContentSnapshot 1:N ContentAsset`；`ContentSnapshot 1:N AnalysisJob 1:N AnalysisArtifact 1:N EvidenceReference`；`User 1:N Friendships/Shares`；`Bookmark 1:N Shares`；`User 1:1 CreditWallet 1:N CreditLedger`；`AIProvider 1:N AIModel`；`User 1:N AITaskRoute`；`AnalysisJob → Resolved AI Model/Credential`。注意 Snapshot 的私人範圍不因共享 Content 自動變公開。

## 11. REST API 契約基準

共通前綴 `/api/v1`；回傳 JSON、分頁用 Cursor；JWT／Session，客戶端不得自行指定 Owner；需 OpenAPI 3.x＋Zod/schema 驗證；失敗回應含 `error.code`, `message`, `requestId`；429／403／409／422 合理使用；非同步工作回 202。上傳用短效受控 URL、驗證檔案後入正式儲存區。

| 領域 | API |
|---|---|
| Auth | `POST /auth/register`, `/auth/login`, `/auth/oauth/google`, `/auth/refresh`, `/auth/logout`; `GET /users/me`; `POST /auth/identities/link` |
| 收藏 | `POST /bookmarks`, `GET /bookmarks`, `GET/PATCH/DELETE /bookmarks/:id`, `GET /bookmarks/search` |
| 附件 | `POST /assets/upload-intents`, `POST /assets/:id/complete`, `GET /assets/:id/access`, `DELETE /assets/:id` |
| 分析 | `POST /analysis/estimate`, `POST /analysis/jobs`, `GET /analysis/jobs/:id`, `POST /analysis/jobs/:id/cancel`, `GET /bookmarks/:id/analysis` |
| 好友 | `GET /friends`, `POST /friends/invitations`, `POST /friends/invitations/:id/accept`, `/reject`, `DELETE /friends/:userId` |
| 分享 | `POST /shares`, `GET /shares/inbox`, `GET /shares/:id`, `DELETE /shares/:id` |
| 安全 | `POST /users/:id/block`, `DELETE /users/:id/block`, `POST /reports` |
| Credits | `GET /credits/wallet`, `/credits/transactions`, `/credits/usage` |
| AI 路由 | `GET /ai/providers`, `/ai/models`, `/ai/routes`; `PUT/DELETE /ai/routes/:taskType`; `POST /ai/routes/validate`, `/estimate` |
| BYOK (Beta) | `GET/POST /ai/credentials`, `DELETE /ai/credentials/:id` |
| RAG (Beta) | `POST /ask/sessions`, `POST /ask/sessions/:id/messages`, `GET /ask/evidence/:id` |
| 查證 (Beta) | `POST /verification/estimate`, `/verification/requests`, `POST /verification/requests/:id/approve` |

**新增收藏範例**：

```json
{
  "url": "https://example.org/article",
  "intent": "下次研究時參考",
  "status": "UNREAD",
  "visibility": "PRIVATE",
  "analyze": true,
  "clientRequestId": "unique-on-device"
}
```

**逐任務路由範例**：

```json
{
  "taskType": "COMMENT_ANALYSIS",
  "primary": {"provider": "OPENAI", "modelId": "validated-model-id", "credentialMode": "PLATFORM"},
  "fallback": {"enabled": true, "provider": "GEMINI", "modelId": "validated-fallback-model"},
  "limits": {"maxCredits": 3, "maxRetries": 2}
}
```

## 12. MVP Issue Backlog（依實作順序）

| Issue | 內容 | Gate |
|---|---|---|
| 001 | pnpm Monorepo，TS/Lint/Test 共用設定 | 基礎 |
| 002 | Docker Compose：API/Worker/DB/Redis/S3/Gateway | 基礎 |
| 003 | CI、Migration、Seed、Health Checks | 基礎 |
| 004 | React Native + Expo Development Build 分享接收 PoC（框架已定案） | PoC |
| 005 | Android Share URL/Text/Image；返回來源 App | PoC |
| 006 | iOS Share Extension＋App Groups；分享、離線交接 | PoC |
| 007 | IncomingSharePayload 契約、裝置持久佇列 | PoC |
| 008 | User/Auth/Sessions；Email、Google／安全綁定 | MVP |
| 009 | Contents/Bookmarks CRUD、URL Normalizer、去重 | PoC/MVP |
| 010 | 收藏列表、詳細、編輯、原網址跳轉 | PoC/MVP |
| 011 | Content Resolver 介面、不同平台 Capability Matrix | MVP |
| 012 | 一般網頁文章擷取與 Snapshot、權利判斷 | MVP |
| 013 | Instagram/TikTok URL 限制與截圖／文字備援 | MVP |
| 014 | YouTube 可用 Metadata／留言樣本實測與解析 | MVP |
| 015 | 附件 Upload Intent、隔離、授權、保存到期刪除 | MVP |
| 016 | BullMQ Jobs、重試、部分完成、錯誤分類 | MVP |
| 017 | AI Provider Adapter＋能力 Registry＋任務路由 | MVP |
| 018 | 文章分析＋Zod 產出驗證 | MVP |
| 019 | 圖片／影音分析與字幕／畫面來源區分 | MVP |
| 020 | 留言分析＋樣本涵蓋聲明 | MVP |
| 021 | 綜合摘要＋證據／覆蓋狀態 | MVP |
| 022 | Credits Wallet、Reservations、Ledger、費用記錄 | MVP |
| 023 | 好友申請、指定分享、收件匣、撤銷 | MVP |
| 024 | ACL、欄位隔離、封鎖與檢舉 | MVP |
| 025 | 手機 Auth、收藏詳情四分頁、同步狀態 UI | MVP |
| 026 | Web 最小收藏管理、Admin 健康／審核 | MVP |
| 027 | 資料匯出、刪除、備份還原、安全掃描 | MVP |
| 028 | 兩平台真機 E2E、來源回跳、AI 失敗驗收 | MVP |
| B01 | 單篇 RAG、Evidence ID、安全引用 | Beta |
| B02 | 跨收藏 Hybrid RAG、pgvector、權限索引 | Beta |
| B03 | 共同清單與成員權限／問答 | Beta |
| B04 | 智慧時效提醒（不自動重抓） | Beta |
| B05 | 外部查證逐次批准、查詢脫敏、證據比較 | Beta |
| B06 | 使用者模型路由 UI、BYOK、備援策略 | Beta |

**Issue Definition of Done**：有 API/型別契約、相關 Migration、權限驗證、成功／失敗與重試測試、必要的文件和可重現 Demo；不得只完成 happy path。

## 13. 驗收門檻（Release Gates）

**Gate 0**：Android/iOS 實機從至少 YouTube＋Instagram 分享 URL，返回來源 App；離線保存、網路恢復後同步；一次重試不重複收藏。

**Gate 1**：AI 不可取得內容時仍保存 URL；文章、影音、留言分別呈現完成／部分／不可用；AI 無證據不能偽造摘要，模型切換不破壞 Schema。

**Gate 2**：分享／撤銷／封鎖可正確限制 Private Notes 與附件；API 越權測試全部通過。

**Gate 3**：Credits 無超扣／雙扣；可還原 DB 與合法保存附件；登入、刪除、匯出、SSRF 與惡意上傳測試通過；管理入口受保護。

**Beta Gate**：RAG 引用只指向實際授權證據；未獲查證同意時外部搜尋工具呼叫數為 **0**；查證後保留原始版本與來源日期。

## 14. 實作時必須注意的風險與待驗證 ADR

1. `ADR-011` 行動框架已確定 React Native + Expo；PoC 只驗證 Expo 共享接收能力、Extension 使用體驗與可能的功能缺口，不重啟框架選型。
2. 社群平台 API、留言權限、Meta／TikTok 等平台資料保存及 AI 使用條款，隨時可能變更；不得保證所有 URL 都完整可分析。
3. Google OAuth 的安全憑證驗證、帳號綁定；不要憑 Email 自動合併。
4. Object Storage：選用目前可維護的 S3-compatible 方案；分離暫存上傳與正式授權儲存。
5. Prisma／其他 ORM 搭配 PostgreSQL RLS 及多租戶連線池的隔離方式；必須測試，而非只有圖面規劃。
6. 私人部署不規劃商店上架；Credits 先供內部配額管理，不代表正式收費已可用。
7. BYOK 的安全保管、Provider 端帳單差異、允許的資料流向與失敗備援，需要獨立 UX 同意。
8. Expo 與 React Native 版號、iOS／Android SDK 要以開始實作時的官方相容矩陣決定；不要從舊建議硬套固定版本。

## 15. 建議交給 AI Coding Agent 的首輪執行指示

> 你是本專案的主工程實作者。請完整閱讀此 PRD。**先只開發 M0 Share-to-Save PoC，不要直接展開所有功能**。建立 ADR-011 決策紀錄、Monorepo、最小 Docker Compose、NestJS 收藏 API、PostgreSQL Schema、React Native + Expo Development Build 專案、Expo 分享接收 PoC（Android/iOS）及裝置端可靠暫存。先用假資料及無 AI 的流程實作。所有外部版本與 API 行為按官方文件驗證。每完成一項，交付修改檔案、執行指令（目的／效果）、測試結果及未解決風險。禁止未經確認加入自行爬取私人社群資料的功能。PoC 成功後，再照 Issue Backlog 依序開發。

## 16. 參考官方文件（實作前核對當前版本）

- React Native：https://reactnative.dev/docs/getting-started
- Expo：https://docs.expo.dev/
- Expo Sharing：https://docs.expo.dev/versions/latest/sdk/sharing/
- Expo Development Builds：https://docs.expo.dev/develop/development-builds/introduction/
- Android 接收分享：https://developer.android.com/training/sharing/receive
- Apple Share Extension：https://developer.apple.com/library/archive/documentation/General/Conceptual/ExtensibilityPG/Share.html
- Apple App Groups：https://developer.apple.com/documentation/xcode/configuring-app-groups
- NestJS：https://docs.nestjs.com/
- NestJS OpenAPI：https://docs.nestjs.com/openapi/introduction
- PostgreSQL RLS：https://www.postgresql.org/docs/current/ddl-rowsecurity.html
- pgvector：https://github.com/pgvector/pgvector
- Docker Compose：https://docs.docker.com/compose/
- BullMQ：https://docs.bullmq.io/
- YouTube commentThreads：https://developers.google.com/youtube/data/reference/rest/v3/commentThreads/list
- OpenAI 模型：https://platform.openai.com/docs/models
- Gemini 模型：https://ai.google.dev/gemini-api/docs/models
- Claude 模型：https://docs.anthropic.com/en/docs/about-claude/models/overview
- OWASP RAG 安全：https://cheatsheetseries.owasp.org/cheatsheets/RAG_Security_Cheat_Sheet.html
- Apple App Store 審查：https://developer.apple.com/app-store/review/guidelines/

---

**結語**：本文件是整段討論的完整交接基準，並非宣稱已完成所有可執行的 SQL Migration、OpenAPI JSON 或行動端代碼。最重要的實作策略是 **先驗證雙平台真正能收藏，再建立可信的分階段 AI 與權限設計，最後擴展到 RAG、網路查證及完整社群**。