# SOURCE-03e2 — 隔離備份及還原工具

scripts/ops/snapshot-backup-restore.sh 為可信本機操作者工具，使用 Bash、Docker Compose、Docker PostgreSQL 17、SHA-256 工具（sha256sum 或 shasum）。不連入任意指定還原目標，不覆寫既有 DB，不提供自動部署或解封。必須使用可信 Docker daemon 與可信備份；pg_restore 可執行 archive 所含 SQL，不可接受陌生來源 dump。

## 操作方式

在 repo root 建立受保護的備份儲存目錄（下例假設 /secure/backups 已存在）後執行：

```sh
bash scripts/ops/snapshot-backup-restore.sh backup standard .env /secure/backups
```

以既有 standard Compose postgres 執行一致性 custom-format pg_dump，建立全新的 mode 700 目錄，輸出 archive.dump 與 archive.sha256；不刪除原始資料。private 部署使用 private 與實際 env-file。需確認 Docker context、Compose project 及 env-file 指向預期來源。

```sh
bash scripts/ops/snapshot-backup-restore.sh verify /secure/backups/snapshot-backup.EXAMPLE
```

以實際輸出路徑替換 EXAMPLE；驗證完整性，不還原、不刪除資料，也不驗證來源身分或 archive 語意。

```sh
bash scripts/ops/snapshot-backup-restore.sh restore-isolated /secure/backups/snapshot-backup.EXAMPLE /secure/backups
```

驗證原檔及私有暫存副本，建立全新 PostgreSQL 17 容器（network none、無主機目錄掛載、無正式資料卷、無對外 port），只還原至該隔離 DB。必須有現行 Migration 026 guard schema；缺少則拒絕，不自動升級舊 schema。隔離交易設定 guard、清除全部 content_snapshots（不論有效期），驗證 guard 不可解除及快照清空，再輸出新的 snapshot-quarantine.* 目錄，包含 archive.dump、archive.sha256、RESTORE_STATUS=QUARANTINED_RECOVERY_ONLY。保留 bookmarks、權利紀錄等其他資料；不重新開放 source rights，不能將 recovery artifact 當作正式可用服務。舊權利可能仍顯示 active，但 gate 拒絕 database-backed capture/read/list/approve。隔離容器及暫存檔通常透過 trap 清理；SIGKILL、Docker daemon 故障或主機掉電仍可能留下資源，需操作者檢查。

## 安全限制

備份及 recovery artifact 都可能含帳號、email、token hash、權利證據與其他敏感資料。mode 700/umask 077 不等於加密；應存於受控加密儲存、獨立備份與權限管控，不上傳 GitHub artifacts 或公開位置。SHA-256 只檢查檔案完整性，不是簽章、來源認證或防止攻擊者同時替換 checksum；原始備份仍含舊快照。刪除邏輯資料不等於磁碟/WAL/backup 安全抹除。此工具不保證任意 pg_restore/PITR 被偵測；只保護規定的隔離流程。沒有完整的 auth/session/account rollback reconciliation、外部撤銷帳本、恢復權利程序、正式 DB roles 或資料保留政策。不得把 recovery artifact 直接接到 API/worker；正式復原流程尚待設計驗證。資料量大時需預留暫存與隔離 volume 空間，未建立效能/容量保證。

## CI

Disposable Compose 先 seed 快照與權利，建立舊備份後才在來源 DB 撤銷其中一筆；驗證篡改 archive 拒絕；執行 restore-isolated，另建獨立容器還原輸出產物驗證 guard、零 snapshots、收藏保留、舊 active 權利存在但受隔離，檢查來源 guard/快照/撤銷狀態未被還原操作更動。先於 SOURCE-03e1 permanent quarantine fixture 執行，不將任何備份上傳 CI artifact。iOS 維持暫停。
