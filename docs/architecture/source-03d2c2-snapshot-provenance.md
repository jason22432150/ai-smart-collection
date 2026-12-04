# SOURCE-03d2c2 — 最終來源追溯與權利綁定

Migration 025 新增 content_snapshots.final_url_sha256；格式為 64 字元小寫 hex SHA-256。舊快照維持 NULL，禁止 UPDATE 改寫或回填此欄位。標準與私人 Compose 均載入新 migration。新 writer 從內部 grant/capture transport context 的實際 finalUrl 計算 UTF-8 SHA-256，使用 parameterized INSERT，重複保存時要求既有列的 digest 精確相符；不接受 caller 提供的 digest，亦不延長期限或升級舊列。

Reader/Lister 將該欄位提供給內部 transactionReadPolicy；database-backed policy 要求合法非 NULL digest 與 immutable storage rights 的 final_url_sha256 相符，並保留既有 owner/source/content、basis/reference、有效期、Session ACL。無資料、舊 NULL、錯誤 digest 均拒絕，列表略過且不可用作游標。對應 raw URL 與 digest 不進入讀取 DTO。舊快照不回填，即使碰巧存在相同權利；同 parser version 的舊列可能阻擋新的有效寫入，需經可信清理或到期清除後重新擷取，不能自動覆寫。

此為獨立 capture provenance 綁定，非對外部網站內容或合法授權的密碼學簽章。資料庫特權角色仍可直接 INSERT 偽造 digest；通用 fixture policy 不等於正式權利政策。既有欄位不全面不可變；不自動遷移、刪除或重新核發舊資料。正式 deployment 仍需受限 DB roles、正式可信權利核發、全流程 lock/deadline、配額、撤銷大量資料分批、備份還原防復活與安全運維。無正式 HTTP、AI、分享、自動排程或 iOS 變更。

CI 包含 SQL constraint smoke（首次/重複 migration）、unit 測試實際 redirect digest/duplicate 參數、disposable PostgreSQL 真實 redirect、正確匹配、舊 NULL、錯誤 digest、游標拒絕、禁止回填/清空及 duplicate 拒絕。
