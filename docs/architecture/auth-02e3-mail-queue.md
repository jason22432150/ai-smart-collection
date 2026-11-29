# AUTH-02e3 — 非同步郵件請求佇列（內部核心）

- 先執行 AUTH-02e1 限流，對格式有效的已知/未知 Email 採完全相同入列路徑，不查帳號、不產生 Token、不等待 SMTP。均回傳固定 accepted:true；受限請求亦同。Redis/DB 不可用回通用錯誤，HTTP 層仍須統一映射與處理網路 timing；尚無公開路由。
- PostgreSQL migration 005 新增短期佇列。Email 使用獨立 32-byte AES-256-GCM 金鑰、每筆隨機 96-bit nonce、AAD 綁定 UUID/用途；不入庫明文 Email 或 Token。最多 1000 個待處理請求，advisory transaction lock 序列化入列，5 分鐘過期，入列與領取時清除過期資料。所有 Worker 必須使用相同金鑰；正式環境需要祕密管理、定期清理與金鑰輪替計畫（舊金鑰任務須先排空）。
- Worker 以 DELETE + FOR UPDATE SKIP LOCKED 原子領取；只有成功領取者可處理，領取後才查帳號、產生原有 hash-only Token 並呼叫 SMTP。未驗證 EMAIL-only 帳號可重寄驗證信，已驗證 EMAIL 帳號可重設。不存在帳號不寄信。內部 outcome 不可回給請求人。
- At-most-once：進程當機或寄送結果不確定不自動重試，避免重複寄信。此策略犧牲故障時的可靠投遞；使用者可在冷卻時間後重送。SMTP 可能已接受但未確認，已產生的 Token 保留正常有效期，不撤銷其他合法 Token。不同使用者主動請求仍可各有一封信。
- 此 PR 僅提供 request/runOnce API，未啟動常駐 Worker、不設定真實 SMTP、未引入公開端點；正式 Worker 需隔離程序、硬性 deadline、健康檢查與不含個資的聚合監控。正式部署前須完成 registration 與 queue 編排、弱密碼封鎖、登入 Session/ACL。CI 使用 disposable PostgreSQL 和注入式 SMTP，不寄真實郵件。
