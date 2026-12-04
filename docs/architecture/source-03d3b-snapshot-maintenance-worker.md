# SOURCE-03d3b — 獨立快照維護 Worker

標準與 private Compose 新增選用 profile snapshot-maintenance，預設不啟動。共用已鎖定依賴的 API Dockerfile，僅將 retention/maintenance CJS 額外複製至 runtime；不將 capture、writer、reader、rights administration 接線至正式 API。獨立非 root 容器、無對外 port、read-only root filesystem、cap_drop ALL、no-new-privileges、init、45 秒 graceful stop、restart unless-stopped。等待 migration 完成才啟動，使用明確 PostgreSQL connection fields，不注入 API JWT、SMTP、Redis 或 AI credentials。現階段仍共用 smart_collection DB 帳號，非資料庫最小權限隔離；正式角色權限與網路隔離須後續強化。

每輪依序執行一批 revoked 與一批 expired（預設各 250，1–1000），共用 306 advisory lock，各自交易、互相不因單批失敗而阻止另一類清除。正常每 300 秒輪詢，允許 10–86400 秒；失敗 exponential backoff 5、10、20… 秒，最多 300 秒且不超過設定輪詢週期；busy 最多 10 秒後重試。短批次或空批次不代表清空。SIGTERM/SIGINT 中止等待，當前交易正常完成或失敗後不再發起下一批，pool.end() 關閉連線。不是強制取消正在進行的 DB query；45 秒後容器仍可能被 SIGKILL，DB rollback 及後續重試。JSON 日誌只記 event、模式、配置、刪除筆數與失敗/busy 計數，不記 SQL 錯誤原文、內容或密碼。loop 模式失敗持續退避，不提供健康端點；需由運維監看 failed 計數與長期積壓。

在完成備份、還原及部署前置檢查後，才由操作者選擇啟用。一般 Compose 的單次執行（對目標 DB 真的刪除符合條件的快照，不是 dry-run）：
```sh
docker compose --env-file .env -f infra/compose.yaml --profile snapshot-maintenance run --rm snapshot-maintenance node apps/api/dist/source-snapshot-maintenance.cjs --once
```
該指令執行一次各類清除批次；遇 busy、錯誤或未執行完整兩批 exit 1。正式長駐啟用：
```sh
docker compose --env-file .env -f infra/compose.yaml --profile snapshot-maintenance up -d --build snapshot-maintenance
```
將建立／建置並啟動維護容器及必要 DB/migration 依賴，週期性執行不可逆的邏輯 DELETE。停止：
```sh
docker compose --env-file .env -f infra/compose.yaml --profile snapshot-maintenance stop snapshot-maintenance
```
停止維護程序，不刪除資料卷；停止前已提交的刪除不會復原。private 部署使用其既有 env-file 與 compose.private.yaml。請勿在正式 DB 上執行 disposable CI fixtures。

CI 新增依賴免費 unit tests（配置、順序、failure isolation、busy、退避、abort、once status）與 disposable Compose 真實 PostgreSQL 測試：seed 1 expired、1 revoked、1 valid，透過一個獨立容器 --once 清除前兩筆，檢查 valid/bookmark/tombstone 保留，清除測試 fixture；再啟動 loop 並觀察 cycle、正常 SIGTERM 及 exit 0。未改 iOS。未啟動使用者實際部署，未處理備份還原防復活或大資料量索引效能。
