# SOURCE-04b1 — NestJS 來源擷取內部服務

將既有 source resolver、短效單次 grant、HTTPS transport 及 UTF-8 article parser 接到 SourceRuntime Nest provider，並打包 CJS 相依模組。正式 provider 只允許已就緒的 private runtime 模式（拒絕 demo、jwt-preview、legacy）；使用 AuthRuntime 的真實 JWT verifier 與受限 DbService pool，不自行驗證假 token。plan 接受 accessToken、bookmarkId、operation，依已確認的有效 Session、核准帳號與 owned bookmark 取得 canonical URL，回傳既有來源規劃（包括 BLOCKED_TARGET）及 articleCaptureConfigured，不暴露 URL、token、grant 或 proof。規劃不是授權，不發 DNS/HTTP，也不是持久 consent。底層 verifier 仍可能依既有流程確認首次 JWT 交付；來源規劃本身不寫收藏或快照。

可信內部 composition factory 可注入服務端 transient rightsPolicy 與 transport，captureArticle 只接受精確欄位及相符的首次／重新擷取 consent，內部核發並立即消耗 ARTICLE grant，拒絕外來 URL、權利政策、grant、持久化或 AI override。沿用每跳前後重新驗證、同源轉址、DNS pin、TLS 與資源限制，最多四個 in-flight capture（每 instance）。沒有 queue、重試、持久快照或 AI 權利。錯誤以固定分類回傳。測試注入權利及傳輸不是正式權利證明。

正式 Nest provider 刻意未注入權利政策：articleCaptureConfigured=false，captureArticle 一律拒絕有效擷取請求，不實例化外網 transport；不提供 enable flag、HTTP route 或外部服務。Runtime DB role 沒有快照、權利或 restore guard 資料表存取權。尚需持久 consent、可信來源權利證據、隔離 Worker egress、全域／每帳號配額、可取消及有期限的 policy/DB I/O、任務授權重驗、快照 transaction locks 與權限設計；不可把 in-process grant/JWT 當作可跨程序持久 worker 授權。已有 parser CPU/記憶體風險及撤銷與 I/O 的非原子競態仍需處理。Source-04b2 應先設計持久任務與權限邊界，再允許真實網路擷取。

CI 增加離線 source runtime 測試：跨輸入欄位、拒絕預設擷取、權利明確批准／拒絕、不同操作 consent、四個同時擷取上限。私人 Compose CI 利用真實登入所得 JWT、受限 PostgreSQL 角色與已編譯 Nest provider，透過獨立 Nest application context 及真實 JWT verifier facade 驗證 provider 註冊、跨帳號拒絕、已撤銷 Session 拒絕、blocked target、無公開 route、預設停用。沒有外網 DNS 或 HTTP fixture、正式資料庫或 iOS 修改。此階段不是正式擷取已上線。
