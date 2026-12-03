# SOURCE-03a — 私人內容快照 Schema

本階段只建立 PostgreSQL migration 023 及 disposable DB 約束測試。尚無寫入服務、讀取 API、RLS 或背景工作；SOURCE-02b 的 transient read 結果不能直接存入本表。

沿用現有 bookmark 作為內容識別（暫不新增全域 contents 表），避免跨使用者共享。owner 必須存在於 auth_users；(owner_id, bookmark_id, canonical_url) 複合 FK 必須對應同一收藏，拒絕 Demo owner、跨帳號及錯誤網址；刪除收藏會 cascade 移除其快照，不能影響其他帳號。此為資料完整性約束，不是讀取 ACL。

記錄擷取用途、時間、解析方式與版本、原始 Buffer SHA256、metadata、本文、來源未驗證與覆蓋狀態。相同 owner/bookmark/hash/parser version 唯一，變更 hash 可建立另一版本；不跨帳號去重。不保存原始 HTML、Cookie、token、私人備註、授權 secret 或 AI 產出。只有 STORAGE_APPROVED 且明示權利依據與 reference 才符合 schema；這些值須由後續可信政策決定，不能由使用者自行填寫即取得授權。未指定權利不寫入。

私人限定，保存期限有限且不超過擷取時間後 30 天（保守暫定上限，後續依權利縮短），不能無限延長。同一內容去重不應延長期限。現有 DB CHECK 不會在時間經過時自動刪除資料，正式 writer 啟用前必須先實作到期拒讀、定期清除、備份保存與還原後到期清理、授權撤銷、完整帳號 ACL、服務層冪等及來源權利檢查。資料表尚無正式 writer，因此 migration 本身不開始保存外部內容。未新增 evidence chunk 或 AI 權限，下一階段另做。

一般與私人 Compose migrate 均納入 023，現有資料不回填、不刪除；CI 在 disposable PostgreSQL 的首次 migration 與重複 migration 後執行相同 rollback fixture。保留 iOS 暫停。正式升級、真實 DB 備份復原驗收仍需依既有 runbook。
