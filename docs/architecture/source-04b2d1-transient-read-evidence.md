# SOURCE-04b2d1 — 短暫來源讀取權利證據

Migration 031 新增 source_read_evidence，依 owner、原始 canonical URL SHA-256、每一精確 target URL SHA-256、operation 分隔。首次擷取與重新擷取獨立。只接受 OWNER_AUTHORIZED / LICENSE_PERMITS_TRANSIENT_READ、opaque evidence reference、已生效且最多 720 小時有效期限、一次不可逆撤銷。無原始網址、正文、JWT 或完整權利文件；雜湊和識別碼仍屬敏感資料。既有 storage rights 不等同此讀取權利。刪除 bookmark 不清除權利紀錄；帳號刪除 cascade。原鍵過期或撤銷後不能就地重新核發；更新政策及日後續期需要新設計。可信管理者仍可直接 INSERT/DELETE/DDL，故 DBA 不在此防護邊界；本輪未提供正式核發介面、證據真實性核驗或自動權利來源。

新增 source_fetch_worker NOLOGIN 角色，禁止直接資料表存取、角色提升、入列、離線審查 claim/check 及快照維護；僅能執行受限 check_source_read_evidence。函式綁定 job、lease、canonical digest、operation，借用既有離線 POLICY_REVIEW 租約作為測試上下文，使用共用 advisory lock、owner/session/bookmark/restore guard 重驗及 evidence row share lock。每次檢查必須同時具有原始 URL 與目標 URL 的未撤銷有效證據。原始來源撤銷時，已核准 redirect 亦不再通過。查詢不回傳權利 reference、原始 URL、內容或身份資料。SQL 僅檢查摘要；可信 JS adapter 才檢查 HTTPS、精確 URL 表示、同源及 WEB 分類。不是完整 SSRF 防護。NOLOGIN 角色未提供正式密碼或 provisioning/container。

source-read-evidence.cjs 接收可信的 job/lease/original URL/operation，SQL 僅傳 digest 與識別碼。回傳結構化 evidencePresent + networkEnabled=false、persistentStorageAuthorized=false、aiProcessingAuthorized=false，而非既有 transport callback 要求的 true。即使 evidencePresent=true 也不是實際擷取授權；避免意外插入既有 transport 就開始連網。沒有改動正式 API、queue、deny-only runner、capture 或 transport 路徑。實際可執行的 fetch lease、權利核發/撤銷管理流程、每跳授權與固定 IP Egress 邊界待後續；資料庫檢查和外部 I/O 非原子，需專門設計取消與失效處理。

既有還原工具關閉 source_storage_restore_guard 並清除 queue；舊 evidence 即使仍留在隔離備份亦不能通過 check。不是完整復原後權利調和或資料抹除；不得部署隔離復原副本。CI fixture 暫開專用角色，測試精確 target、operation、跨帳號、逾期、撤銷、錯誤租約與已撤銷 Session，確認 API/Worker 權限隔離、不可修改期限或反轉撤銷、原始 evidence 撤銷使 redirect 失效、migration 可重複執行。測試來源僅是本機合成證據，不代表真實授權，沒有 DNS/HTTP。測試後清除 fixture 帳號/收藏與 NOLOGIN。iOS 維持暫停。
