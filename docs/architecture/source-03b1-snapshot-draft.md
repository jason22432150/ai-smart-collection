# SOURCE-03b1 — 私人快照保存前置層

SOURCE-03a schema 已合併。此階段只建立內部 createWebArticleSnapshotDraft factory，沿用 SOURCE-02b 已消耗的單次 grant、安全 transport、parser 與 live authorization。既有 createWebArticleCapture 的 transient 回傳契約不變。

必須注入獨立可信的 snapshotPolicy，沒有預設允許，也不採信 request 權利、owner、URL 或期限。只有 transient read 通過且有可保存的本文或 metadata 時，才向 snapshotPolicy 提供由服務端確認的 owner、bookmark、用途、canonical/final URL、內容雜湊與時間。政策須同時審核原始與最終來源、實際內容版本及保存用途，回傳明確 STORAGE_APPROVED、合法 rights basis、非 secret 的 opaque reference，以及 epoch milliseconds 絕對期限。最長 30 個 24 小時，不能超過政策實際允許期限；拒絕未知、過期、無限期或異常授權。政策結束後再檢查 live grant、Session、URL 與 transient read policy，若授權被撤銷或時間已過則不產生 draft。

回傳唯讀記憶體 draft，對應 migration 023 的欄位；parserVersion 暫固定 1，parser 行為變更須同步維護版本。NONE 僅允許有 metadata 且未截斷的空本文，PARTIAL 保留來源不可信標記。只回傳 canonical URL，不回傳 redirect URL、token、session、原始 HTML 或原始 buffer。draftOnly=true、persistentStorageAuthorized=false、aiProcessingAuthorized=false；這不是可重播的保存 capability，也不能放入 queue、log、HTTP response 或當作 SQL 寫入參數直接信任。

正式 writer 仍未實作與啟用；後續必須在寫入交易中重新確認使用者、Session、收藏、權利紀錄與有效期，保留冪等且不延長期限；另需完成到期拒讀/清除、撤銷、配額、備份/還原、真實 DB 整合、callback 期限/取消及 I/O 非原子競態處理。尚無持久權利政策、排程或任何 AI 授權。iOS 維持暫停。現有 SOURCE-02b CI 測試步驟涵蓋新增離線 fixtures，沒有新增 workflow 或 dependencies。
