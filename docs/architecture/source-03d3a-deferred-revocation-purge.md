# SOURCE-03d3a — 撤銷持久化與分批清除

取代 SOURCE-03d2c1 的同交易全量刪除設計。內部 administration.revoke 仍須可信 authorizer、owner account lock 與 rights row lock，但只提交不可逆 revoked_at，不再於該交易 DELETE snapshots。成功回 {outcome:'REVOKED'|'ALREADY_REVOKED',cleanupRequired:true}；此旗標指示需要維護流程，不是待刪筆數或保證仍有殘留。重複撤銷保留原時間。DB-backed writer/reader/lister 在撤銷提交後拒絕，既有 in-flight 讀取交付非原子；直接 SQL 與測試通用 factory 不在此保證內。

pruneRevokedSnapshots(pool,{batchSize}) 使用與 pruneExpiredSnapshots 相同 advisory xact lock (245819,306)、預設 250、上限 1000、1s lock timeout / 5s statement timeout。依 snapshot ID 選擇有限資料列 FOR UPDATE OF s SKIP LOCKED，以 owner_id、PostgreSQL SHA-256(convert_to(canonical_url,'UTF8')) 與 raw_content_sha256 精確匹配不可逆撤銷紀錄；刪除時重驗匹配。不因 final URL hash、reference 或 parser version 不同而保留同一被撤銷 identity 的快照。沒有權利列、其他 owner、其他 source/content、僅過期未撤銷列均不由此清理器刪除。只鎖 snapshot 列，不反向取得 account/rights locks。共享鎖讓兩類清理器互斥。回 count-only completed/busy，不代表已清空；跳過鎖定列後仍需週期重試。

撤銷成功後即使清除失敗、回滾或程序重啟，權利紀錄仍拒絕保存及讀取。測試在真實 DB 驗證授權核准、撤銷 transaction rollback、撤銷後未刪資料拒讀、advisory 排他、SKIP LOCKED、每批上限、DELETE 後 rollback 不影響 tombstone、跨 owner 保護及 writer/revoke 兩種先後次序。未改正式 Dockerfile、未部署自動排程；下一步為 SOURCE-03d3b 受控維護入口與 opt-in 排程。DELETE 不是安全抹除；備份/WAL 還原防復活仍待完成。批次限制鎖定與刪除量，不保證 SELECT 掃描量；大型資料庫需 EXPLAIN/索引與配額驗證。iOS 暫停。
