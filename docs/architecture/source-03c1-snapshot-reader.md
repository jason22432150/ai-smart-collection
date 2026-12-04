# SOURCE-03c1 — 私人快照單筆讀取服務

內部 createPrivateSnapshotReader factory，必須注入 pool、真實 access token verifier 與獨立可信 transactionReadPolicy。輸入只接受 accessToken、bookmarkId、snapshotId 所需欄位；owner 與 session 由驗證後的 JWT 取得，不接受 caller 指定身分。拒絕錯誤 ID、無效 JWT、非本人收藏、不存在快照與過期資料，統一回 snapshot_read_rejected，避免存在性資訊洩漏。

交易先鎖 auth_users 再以新 statement 檢查 ACTIVE/APPROVED、identity eligibility、Session、JWT deadline，再鎖定相符 owner/bookmark/canonical URL 的 PRIVATE snapshot。先讀取政策所需的內部 metadata（不含本文），由 transactionReadPolicy 使用同一 client 查核並鎖定權利紀錄，不可網路 I/O。必須明確 READ_APPROVED、匹配 rights basis/reference 與有效期限；STORAGE_APPROVED 不代表 READ_APPROVED。實際查詢本文時再以 DB 時鐘確認 retention 與權利/JWT deadline，並再次驗證 live Session。提交前後確認期限；失敗 rollback，不回傳內容。使用交易內 lock_timeout 2s、statement_timeout 5s；此限制不涵蓋任意 callback 或 pool 等待。

成功僅回傳指定單筆 snapshot 的必要內容、metadata、時間、方法、版本及來源不可信標記；不回傳 token、owner、session、權利 reference、canonical URL 或原始 HTML。sharingAuthorized 與 aiProcessingAuthorized 固定 false。無列表、HTTP、快取或公開分享。此為 application-level ACL，不是 PostgreSQL RLS。

現有 disposable Compose 整合測試加入真實 ES256 JWT、跨 owner/錯 bookmark/錯 snapshot、權利拒絕、過期、刪除收藏、停權與觀察 account lock 等待後提交 Session 撤銷。來源與權利 provider 仍是 fixture，不代表正式持久權利政策。正式接線前仍須實作權利紀錄與撤銷鎖協議、清除、配額、備份/還原、timeout/cancellation 與 HTTP 安全；commit 到內容實際交付存在非原子邊界。既有 production Dockerfile 不變；iOS 暫停。
