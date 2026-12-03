# SOURCE-01b — 單次擷取授權核心

本階段為內部、單一 API process 記憶體中的短效 grant，不開放 HTTP、外部擷取、Worker 或資料庫新表。採用既有 Access Token verifyDetailed 與 auth-eligibility 共用資格條件，依 DB 內的 bookmark canonical_url、擁有者、有效且未撤銷的 Session 驗證，不接受客戶端指定 owner 或來源 URL。Demo owner 無 auth_users 資格，不能發放 grant。

issue 需由未來可信服務端確認使用者對特定 bookmark、INITIAL_CAPTURE / REFRESH_SOURCE、METADATA / ARTICLE / MEDIA / COMMENTS 的明確批准。approved=true 僅為內部呼叫契約，不能視為可直接採信的外部授權證明。候選階段需符合 resolver。32-byte 隨機 grant，記憶體僅保存雜湊、URL 雜湊、帳號、Session、bookmark、用途、階段及期限；有效期至多 5 分鐘，且不得超過當次 JWT 或 Session 期限。總量 1024、單帳號 16，過期按次清除。重啟遺失所有 grant，無跨 process 使用。

consume 驗證 token、帳號、Session、bookmark、用途、階段，先同步移除一次性 grant，再重新查 DB 及比對 URL 雜湊；錯誤、到期、URL 改變、停權、撤銷均不得產生可用授權；失敗不重發。不同帳號或 Session 無法消耗他人的 grant。回傳不含原 URL，且 networkEnabled=false。

注意：此為授權決策原型，不是持久化 consent ledger 或完整 ACL／Worker 設計。DB 查詢為當下快照，不會鎖住外部 I/O；日後啟用安全傳輸前，需再次檢查授權、來源權利、DNS/IP 及 redirect。背景工作須設計獨立持久化授權、撤銷／復原及原子領取機制，不能將此 grant 直接當成持久授權。現有收藏流程不變，無新 migration、HTTP API、依賴或 workflow。

Baseline 加入離線 fixture，驗證拒絕錯誤用途、跨帳號、跨 Session、跨收藏、並行重播、期限、URL 改變、DB／驗證器故障、容量及 restart。真實 PostgreSQL／JWT 整合與未來服務端 consent UI 仍待實作驗證。
