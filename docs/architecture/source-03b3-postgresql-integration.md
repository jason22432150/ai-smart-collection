# SOURCE-03b3 — PostgreSQL 快照寫入整合驗證

在既有 NestJS + PostgreSQL E2E job 新增 SOURCE-03b3 專用步驟。只對 CI disposable Compose 資料庫執行；使用真實 PostgreSQL、帳號註冊及核准、ES256 JWT、Session、收藏、單次擷取 grant、HTML parser、Writer 與 SQL transaction。來源 bytes/transport 與保存權利政策仍為離線 fixture，不使用真實外部網站或持久權利提供者。

驗證四筆獨立 grant 同時保存同一內容只產生一列、其餘回 UNCHANGED，SHA256、本文、標題、擁有者、期限正確；相同內容跨 owner 分離、禁止跨 owner grant、拒絕 grant replay；較長權利期限不延長舊列、較短期限不接受超出授權的舊列；拒絕權利時不寫入；在真實 INSERT 後注入失敗並確認 rollback；以 pg_blocking_pids 確認 Writer 等待真實 session row lock，再提交撤銷並驗證拒絕寫入；過期列不能復活。fixture 僅刪除本次建立的收藏與帳號；容器與 volume 由既有 CI cleanup 處理。

測試時才將明確列出的 source modules 與 fixture tar 到容器暫存路徑，離開步驟時移除；不變更 production Dockerfile、正式啟動、HTTP route 或相依套件。CI pool 的 statement/lock timeout 與步驟 timeout 用於測試，不代表已建立正式服務的 timeout 或權利鎖定協議。

本階段不能宣稱真實來源 rights policy、網路、權利撤銷與 identity 鎖協議、所有 commit 時序、commit 結果不確定性、到期清除、配額、備份還原、讀取 ACL 已驗證。Writer 繼續不接線，iOS 暫停。正式服務須完成剩餘門檻。
