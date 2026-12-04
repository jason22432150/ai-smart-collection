# SOURCE-03d1 — 私人快照到期批次清除

新增內部 pruneExpiredSnapshots(pool,{batchSize})，僅供可信本地維護使用，無 HTTP route、使用者任意刪除參數、正式排程或啟動接線。預設 250 筆，限制 1–1000，使用 PostgreSQL transaction_timestamp() 決定到期，不接受外部 cutoff 或 owner 參數。全帳號已到期快照均符合清除條件，未到期資料不刪除。原有 Reader/Lister 的即時過期拒絕不變。

每次獨立 transaction，lock_timeout 1 秒、statement_timeout 5 秒。獨立 advisory xact lock (245819,306) 避免兩個 retention job 同時工作；忙碌時回 busy/0。依 retention_until,id 選擇有限筆數、FOR UPDATE SKIP LOCKED，再於 DELETE 重驗期限。只取得 snapshot row locks，不反向鎖定 account 或 bookmark。忙碌列留待下次；回 completed/deleted 僅表示該批已提交，不保證資料庫已無過期列。失敗 rollback，commit 結果不確定時不回報刪除數量並丟棄連線；後續可安全重試。

只刪除 content_snapshots 列，不刪除 bookmarks、帳號或 Session，不回傳文章、owner、ID 或 rights reference。這是邏輯資料庫刪除，不是磁碟、WAL、備份的安全抹除。已刪除的快照 ID 不再可讀；日後重新擷取同內容仍須新的單次 grant 與有效保存政策，可能建立新 ID，不能聲稱存在永久 hash tombstone。若授權撤銷，後續必須有持久權利紀錄阻止重新擷取，不能僅靠 DELETE。

Disposable PostgreSQL CI 加入批次上限、advisory 排他、SKIP LOCKED、實際 DELETE 後注入 commit 前錯誤與 rollback、跨帳號到期清除、有效快照與收藏保留、空批次重試及刪除後拒讀。仍須完成權利紀錄與撤銷、正式維護入口與排程、備份/還原清除策略、配額、正式政策與鎖協議等門檻。iOS 維持暫停。
