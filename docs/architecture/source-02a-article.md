# SOURCE-02a — 離線文章與 Metadata 解析

依 PRD Issue 012，先實作純資料轉換：由已取得的 UTF-8 Buffer 與 contentType 擷取明確宣告的 title、description、author、publishedAt 及單一 article/main 或純文字，使用固定版本 parse5 7.3.0 / entities 6.0.1（HTML parser，不啟動瀏覽器）。根 workspace manifest/lockfile 同步新增，npm ci 驗證；不自行以 regex 解析 HTML。此階段沒有任何外部網路、AI、API、Worker 或資料庫寫入。

解析結果僅為來源主張，contentTrust=UNTRUSTED_SOURCE、rightsStatus=UNKNOWN、coverage=PARTIAL/NONE，不保證文章完整或內容真實。空值、衝突同類 metadata、非明確 ISO 日期不推測。單一 article 優先，無 article 時單一 main 備援；多 article 或無語意容器不抓整頁。忽略 script/style/template/iframe/svg、導覽、表單、hidden/aria-hidden/inert 及所有 inline style subtree；不解析 CSS 或 JS，不能證明所有隱藏內容均排除。文字不得直接當 HTML render 或當作 AI 指令。無 JSON-LD、外部圖片、連結追蹤、付費牆繞過、登入、社群資料抓取。純文字原樣作文字資料。

輸入最多 1 MiB；DOM traversal 40,000 nodes / 128 depth；本文最多 64,000 UTF-16 code units，標記 truncation。HTML parser 本身仍需後續 Worker 隔離、CPU/記憶體期限及壓力驗證，遍歷限制不等於 parse-time 限制。僅支援有效 UTF-8，其他 charset 拒絕。現有 transport 會剝離 content-type 參數，尚需在啟用前串接 charset 與 source rights / consent，不能直接接上正式擷取。

測試在既有 TypeScript / Expo config job 的 npm ci 之後執行（需 parse5 相依）。依賴變更仍會觸發 Android Native QA；iOS 自動建置維持暫停。未修改 iOS 程式。
