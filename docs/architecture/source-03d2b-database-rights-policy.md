# SOURCE-03d2b — 資料庫權利政策服務

新增 createDatabaseSourceRights 及 createDatabaseAuthorizedSnapshots。內部組合 factory 將既有 capture、writer、reader、lister 綁定資料庫權利政策，無預設允許或自動核發。來源暫時讀取 rightsPolicy 仍必須獨立由可信服務注入，不能因存在保存權利而自動開放網路。來源內容 SHA-256 必須在擷取之後取得，因此撤銷紀錄不能保證在 DNS/HTTPS 前判斷特定內容版本；只阻止後續保存與私人快照讀取。

snapshotPolicy 依 JWT/grant 已驗證 owner、canonical URL UTF-8 SHA-256、實際內容 SHA-256、最終 URL SHA-256、擷取時間查核有效且未撤銷的權利。未知、過期、來源不符拒絕。transactionRightsPolicy 使用 Writer 的同一 client 再查詢並 FOR UPDATE 鎖定權利列，核對 basis/reference/final URL，期限不超出 valid_until。Reader/Lister 亦使用同交易鎖定相符權利列，查核 canonical/content hash、basis/reference、擷取時間與既有保存期限，拒絕無紀錄、過期或撤銷；READ_DENIED 在列表中略過。此處 READ_APPROVED 僅代表有效保存權利下的私人讀取，並非授權分享或 AI。若需要獨立讀取授權種類，須另擴充權利模型。

本階段沒有變更 023 快照 schema：既有快照未獨立保存 final URL hash，讀取依 immutable rights row 的唯一 identity 與 reference/basis 關聯，無法獨立驗證歷史快照的 redirect provenance。正式啟用前須處理 provenance 綁定及未知來源舊快照，不能自動回填或將測試快照當正式證據。既有通用 factory 仍供 fixture 使用，不是強制 DB 層 ACL。權利查核的資料庫交易鎖與撤銷更新互斥；未完成完整 account-first 撤銷鎖協議、撤銷後實際內容清除、可信核發及操作者授權、備份還原防復活、配額及正式接線。讀取提交至實際傳送仍非原子。

Disposable PostgreSQL CI 使用離線文章和 transient policy fixture，但保存與讀取政策使用真實 024 權利紀錄。驗證無紀錄/過期/內容或 redirect 不符拒絕、成功保存/重複/讀取/列表、reference mismatch、跨 owner 隔離、無權利舊快照拒讀、觀察 rights row lock 後提交撤銷、撤銷後拒讀與拒絕保存及重建 bookmark 不繞過。測試直接 INSERT/UPDATE 權利紀錄，不提供正式操作入口。iOS 暫停。
