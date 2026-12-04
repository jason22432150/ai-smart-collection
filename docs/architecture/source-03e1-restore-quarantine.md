# SOURCE-03e1 — 備份還原隔離門檻

舊備份不能證明備份時間之後的撤銷紀錄完整，故本階段採保守策略：還原目標在隔離環境完成 migration 後，由可信還原程序提交 source_storage_restore_guard.quarantined_at；禁止任何正式來源保存、讀取、版本列表及新權利核准。不可假設舊備份中的有效 rights 仍有效。不提供 reopen API；重新啟用需另設可信外部撤銷歷史／權利重驗程序，不能只靠備份內狀態。

Migration 026 建立 singleton，NULL 為正常未隔離，非 NULL 為 quarantine。UPDATE 只能由 NULL 轉為有效非未來時間，禁止更改已設時間、清空或 DELETE。重複 migration 不覆寫既有 row。資料庫權利 preflight 檢查 singleton；transaction-bound write/read/list 與 approve 使用同 client FOR SHARE 鎖定正常 guard，持有至 commit；缺失或關閉時拒絕，DB error fail closed。撤銷與 retention maintenance 仍允許。Reader 已提交而未交付的回應非原子，故不能用此 gate 代替隔離還原環境。沒有變更一般帳號或收藏 ACL。

此 migration 為既有正常部署建立未隔離 guard，並非自動偵測 restore。舊備份、pg_restore、PITR、特權 DDL/TRUNCATE 可還原或繞過 guard；尚未建立外部不可逆帳本，也不能宣稱所有 restore 路徑防復活。正式還原必須完全隔離，完成 SOURCE-03e2 的備份／還原工具、資料清除及驗證後才考慮交付。不可直接在正常資料庫設定 quarantine；本階段沒有正式維護入口，也沒有對使用者資料執行任何刪除或隔離。隔離僅限制 database-backed source service，通用 fixture writer/direct SQL 不受此 gate 強制限制。舊快照物理上仍存在，待隔離還原清除程序處理；備份/WAL 不是安全抹除。來源擷取的暫時網路權利仍獨立，不應視為全面禁止外部網路存取。

Disposable CI 最後以真實權利紀錄及快照驗證正常讀取，提交 quarantine，確認已完成 preflight 的 writer 也拒絕、單篇／列表／cursor 拒絕、既有和未知版本核准拒絕、禁止清空或刪除 gate、仍可撤銷及清除；重複 migration 後確認 gate 未復原。測試 fixture 不應在正式資料庫運行。iOS 維持暫停。
