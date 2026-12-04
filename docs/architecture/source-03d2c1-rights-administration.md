# SOURCE-03d2c1 — 權利核准與撤銷交易

新增內部 createSourceRightsAdministration({pool,authorizeMutation})。必須由可信服務注入 operator authority 與真實權利證據核驗；只有對固定、凍結的操作資料明確回傳 true 才可進入交易。caller 的 approved flag 無效。此 callback 尚非正式操作者身分認證、權利審查或公開 API；不允許由 HTTP 直接傳入任意核准政策。外部授權核驗與 DB commit 非原子，正式服務須處理證據有效期限、撤銷及操作者授權的競態。

核准使用固定 owner / canonical URL SHA-256 / raw content SHA-256 identity，限定同 origin 最終 URL、合法 basis 與 opaque reference，有效期限不超過 30*24 小時。交易先鎖定 account row，再重新查核 ACTIVE/APPROVED 與 identity eligibility，以 DB 時間核發。相同有效且未撤銷紀錄的完全一致重試回 UNCHANGED，不可延長期限、替換 evidence 或復活已撤銷紀錄。

撤銷採同一交易：鎖定 account，再鎖定已存在權利列，第一次設定 revoked_at，刪除相同 owner、canonical URL、raw content SHA-256 的全部快照（包含其他 parser versions），保留 bookmark、權利 tombstone 及其他 owner/source/content。已停權帳號仍可由可信操作者撤銷；重複撤銷保留原時間並清除可能殘留列。未知權利紀錄拒絕，不建立新 tombstone。成功只回 outcome 與刪除數，不洩漏內容或權利證據。失敗 rollback；commit 結果不確定時不回成功且丟棄連線。此為邏輯刪除，並非 WAL/備份安全抹除。單次刪除使用 statement timeout，尚未有正式版本配額；大量歷史資料可能使整筆撤銷 rollback，需後續確保撤銷可先持久化並分批清理的設計。

真實 PostgreSQL 測試涵蓋未授權核發/撤銷、同時核准去重、禁止改寫、跨帳號隔離、多 parser version 清除、刪除後注入錯誤的回滾、撤銷不可逆、寫入前置權利查核後撤銷，以及 writer 持有 account lock 時撤銷等待並在 writer commit 後清除。仍依賴既有內部 writer/read ACL 與共同 DB 鎖協議，非強制 DB-level ACL；不保證任意直接 SQL 或通用 fixture writer 遵守。權利 URL 使用精確既有字串 identity，不是跨 URL/內容的全域封鎖。

SOURCE-03d2c 拆為 c1 核准/撤銷交易及 c2 獨立 final URL hash provenance 綁定與強化整合。正式操作者驗證、權利證據 provider、全面 lock order/timeout、配額、排程、備份還原、HTTP/AI/分享均未啟用。iOS 維持暫停。
