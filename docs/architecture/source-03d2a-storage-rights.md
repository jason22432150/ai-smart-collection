# SOURCE-03d2a — 持久化來源保存權利 Schema

Migration 024 建立 source_storage_rights，以 owner_id、canonical_url_sha256、raw_content_sha256 作為唯一權利紀錄；另外保存 final_url_sha256、權利依據、非 secret opaque reference、issued_at、valid_until、revoked_at。網址雜湊須由可信服務使用一致 canonical URL 規則及 SHA-256 產生；資料庫只驗證格式，不證明來源真實或授權有效。相同帳號與來源、內容雜湊不能因更換 reference 或 bookmark 而建立第二筆。不同帳號權利獨立。沒有 bookmark FK，因此刪除及重建收藏不會移除撤銷紀錄；刪除帳號時 cascade 清除權利紀錄。

暫定保守規則：單筆權利最長 30 天、不可延長或改寫；只允許首次不可逆的 revoked_at 更新。已到期或撤銷的同一帳號、canonical URL、內容版本不能直接重新核准；未來如需合法更新權利，須另外設計稽核與不可繞過撤銷的版本機制。此非整個網站封鎖，不涵蓋不同 URL 或不同內容雜湊；不能視為全域著作權撤銷。保留雜湊仍是關聯資料，不等於匿名，帳號生命週期、備份與保留規則須納入後續設計。

本 migration 不新增 production provider、不修改既有 Reader/Writer，不回填快照、不新增 snapshot FK；既有測試 fixture 仍可建立 snapshot。下一步須建立可信核准入口、基於 DB 權利紀錄的讀取及保存政策、同一交易內鎖定與撤銷清理，拒絕未知、過期、撤銷或不匹配的紀錄，並驗證競態。單靠 schema 不會阻止現有測試 writer，亦不會自動清除內容。直接有權限的 DELETE/TRUNCATE、資料庫管理者或還原舊備份仍可能移除撤銷紀錄，正式部署前須限制角色、維護入口及制定還原防復活策略。未啟用真實內容擷取、HTTP、AI、分享或排程。

標準與私人 Compose 納入 024，CI 在首次與重複 migration 後執行 rollback SQL fixture，驗證唯一性、跨 owner、有限期限、reference 格式、不可延長與撤銷不可逆、刪除重建 bookmark、帳號清除隔離。iOS 維持暫停。
