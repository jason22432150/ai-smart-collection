# AUTH-08e1 — PostgreSQL 備份與隔離還原演練

本輪只提供手動備份／驗證／還原演練，不提供覆蓋正式資料庫功能，不會停止服務、執行 migration 或刪除正式資料卷。Docker 主機管理者才可執行。預設固定 ai-smart-collection-private Compose project，使用專案根目錄 .env.private（權限 0600），檢查 PostgreSQL 容器的 project/service labels 與 major 17；不接受任意資料庫網址。請在部署完成後使用以下指令（目前不必操作）：

```sh
mkdir -m 700 "$HOME/collection-backups"
node scripts/private-backup.mjs backup "$HOME/collection-backups"
```

第一行建立只有本人可讀寫的備份目錄（如已存在請核對權限，不覆蓋）；第二行使用容器內 pg_dump 取得一致性 custom-format archive，以 SHA-256 與 manifest 記錄大小、版本、時間。輸出目錄在 repo 外，檔案 0600、子目錄 0700；先寫入暫存目錄，再驗證並 rename 完整備份。若備份失敗，只清除本次暫存。不要把備份上傳 GitHub、公開 Issue 或 CI Artifact。備份不加密，包含個資、密碼雜湊與授權資料，必須放在受保護／加密磁碟，另外離線保存獨立副本；SHA-256 不提供對惡意篡改的簽章或真實性驗證。

```sh
node scripts/private-backup.mjs verify "/實際備份目錄"
node scripts/private-backup.mjs drill "/實際備份目錄"
```

verify 驗證檔案權限、manifest、大小與 SHA-256；不是完整資料庫驗證。drill 只使用本機 postgres:17-alpine image，建立無網路、不發布 port、不掛載主機路徑的全新臨時容器，在其匿名資料卷內 pg_restore 單一交易，驗證資料表數量及收藏 owner FK、管理員稽核 constraint，最後清理該臨時容器與其匿名資料卷。只接受自己可信來源的備份；不保證隔離能防惡意 SQL 或 Docker/核心漏洞。若程序被強制中止，可能留下名稱 collection-restore-drill-*、標籤 smart-collection.restore=drill 的臨時容器，管理者應確認後再清理，不要刪除正式 volume。需要足夠本機儲存空間。CI 對同一可丟棄的正式模式 fixture 比對資料列數與 schema、拒絕錯誤 checksum、確認原 DB 未變，非生產資料。

範圍限制：本備份僅為 PostgreSQL 邏輯備份，並不包含 .env.private、JWT/OAuth/SMTP 金鑰、Caddy 資料卷、Redis 或未來 Object Storage。環境設定及密鑰需獨立加密保存；Redis 僅目前的限流狀態。真正災難復原需單獨規劃在新資料庫恢復、撤銷舊 Session／邀請與短期 proof，避免歷史授權復活；在確認密碼、帳號與權限回溯風險前不得將還原 DB 接上服務。本工具不提供上線還原、定期排程、備份輪替或跨機器金鑰復原；下一階段才補上維護與復原程序。無新相依套件、migration、workflow。

定期備份及保留政策請參考 [AUTH-08e2](auth-08e2-private-maintenance.md)；本工具本身仍不會永久刪除備份。

舊備份還原後的授權回溯風險，請使用 [AUTH-08e3 recovery-drill](auth-08e3-private-recovery.md) 隔離演練；不會切換正式資料卷。
