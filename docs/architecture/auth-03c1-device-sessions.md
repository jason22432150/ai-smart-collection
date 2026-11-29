# AUTH-03c1 — 裝置 Session 清單及遠端登出（內部）

- 僅接受由受信任配置建立的 Access Token service 驗證結果；不接受 request owner/userId。先按可信 client IP、Access Token SHA-256 subject、全域限流，再驗證 JWT。DB/Redis 故障 fail closed。
- 交易先鎖 auth_users，再重新驗證該 JWT 的精確 sessionId 仍有效，與 refresh/reset 共用鎖順序。驗證成功當下是 JWT 時效基準，交易內再次檢查 Session expiry、撤銷、帳號及 identity 狀態；後續公開 API 需要 DB statement/lock timeout。
- 以 refresh_family_id 代表裝置，UUID keyset cursor，每頁 1–100（預設 50），不回傳 refresh hash、Token、Email 或其他帳號資訊。依 UUID 排序而非時間；createdAt 取保留歷史中的最早紀錄，lastRefreshAt 為最新 session 建立時間（不是 API 活動時間），current 由目前已驗證的 family 推導。
- 指定裝置登出按 verified owner + family 撤銷所有未撤銷紀錄。未知、其他帳號、已撤銷裝置均回固定 accepted:true，無 existence oracle。此操作不允許指定目前裝置，該情境留給 AUTH-03c2。與 refresh 並行時帳號鎖序列化，撤銷涵蓋 successor。
- CI 使用實際 ES256 JWT、PostgreSQL 及注入式限流測試，驗證跨帳號隔離、分頁、輪替後 family 穩定、遠端撤銷與 stale actor race。未新增 HTTP 路由或正式資料庫變更；Audit Log、全裝置/目前裝置登出、清理與正式 ACL 待後續。
