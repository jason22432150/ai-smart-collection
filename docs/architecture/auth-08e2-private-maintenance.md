# AUTH-08e2 — 主機定期備份與保留政策

使用 Node 22 與既有 Docker，不安裝額外備份服務。正式部署完成後，主機管理者可用 daily 命令搭配作業系統排程。預設每天產生一份備份，驗證 SHA-256，列出保留計畫；不自動刪除、移動或覆蓋任何舊備份。不會更改正式資料庫。保留最近 7 份有效備份且保留最近 30 天內所有有效備份（兩條規則任一符合即保留）；非每天成功時也保留至少 7 份。只處理工具生成的精確目錄名稱及 manifest，任何已識別的無效備份（checksum、權限、時間、額外檔案、symlink）阻止輪替。未知檔案及暫存目錄不處理。

## 手動操作（目前不必執行）

```sh
node scripts/private-maintenance.mjs daily "$HOME/collection-backups"
node scripts/private-maintenance.mjs plan "$HOME/collection-backups"
node scripts/private-maintenance.mjs quarantine "$HOME/collection-backups"
```

daily：建立新的 PostgreSQL 備份、驗證、列出政策，不刪除任何資料。若舊備份損毀，新的備份仍保留，但結束碼非 0 提醒檢查。plan：唯讀檢查所有備份，列出 kept/candidates/invalid。quarantine：僅在管理者明確執行後重新驗證並移動逾期候選到同一備份目錄內 quarantine/batch-*，不刪檔；保留原名與內容。先核對 plan 及獨立離線副本，再決定是否移動。隔離區仍占空間，需管理者另行核對、手動清理；本程式沒有永久刪除指令。可在隔離目錄內使用 verify/drill。若搬移途中失敗，已移動資料仍在隔離區，沒有自動回退。daily/quarantine 共用原子目錄鎖，正常退出移除；程序被強制終止可能留下 .collection-maintenance.lock，確認沒有工作執行後才手動移除空鎖目錄。直接執行舊 backup CLI 不受此鎖保護，勿同時執行。

## Linux cron 範例

確認 Node/Docker 絕對路徑、專案位置、備份位置與帳號 Docker 權限，先手動成功執行 daily，再由使用者自行設定 crontab。以下是範例而非實際安裝：

```cron
PATH=/usr/local/bin:/usr/bin:/bin
15 3 * * * cd /absolute/path/to/ai-smart-collection && /usr/bin/node scripts/private-maintenance.mjs daily /absolute/private/collection-backups
```

每日主機時間 03:15 執行備份；cron 須確認失敗通知及 Docker/Node 環境。macOS 可用 launchd（Docker Desktop 必須已執行），不假設 cron 路徑適用所有設備。沒有自動安裝排程、無永久刪除、無雲端上傳；備份仍為未加密 PostgreSQL archive，應放在加密磁碟並保留獨立離線副本。短期授權清理與災難復原仍需後續操作規格。測試使用合成目錄驗證最少保留、最近時間、checksum、symlink、額外檔案、重入與失敗解鎖；真正 pg_dump/pg_restore 仍沿用 AUTH-08e1 CI。

安全更新及授權回溯防護請參考 [AUTH-08e3](auth-08e3-private-recovery.md)。
