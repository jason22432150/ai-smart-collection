# M0 PostgreSQL 舊資料卷升級與重啟回歸驗證

此測試僅使用 GitHub Actions 的**一次性測試資料庫**，不對正式或家用資料庫進行操作。

## 驗收流程

1. 先只啟動 PostgreSQL，確認已執行 001_init.sql，但尚無 002_bookmark_requests.sql 的冪等紀錄表。
2. 在舊 Schema 插入一筆既有收藏，模擬升級前已存在的資料。
3. 啟動 API，使 Compose 的 migrate 服務套用 002 Migration，並執行 HTTP / PostgreSQL 整合測試。
4. 保存舊收藏 UUID、收藏筆數與 Request ID 紀錄數。
5. 關閉並重新啟動測試容器，**保留原 Volume**，重跑 Migration。
6. 比對 UUID 與資料筆數完全一致；API 再讀回舊收藏，舊 Request ID 的重放回原資料，衝突請求仍回 HTTP 409。

## CI 指令與作用

- bash scripts/ci/seed-legacy-postgres.sh：啟動測試用資料庫，在升級前寫入舊收藏。會變動資料庫，僅能對一次性的 CI 資料卷執行。
- bash scripts/ci/verify-migration-restart.sh：停止並重啟目前的 Docker Compose 服務，但不移除資料卷，再比對紀錄。會造成服務短暫中斷，不得在正式或家用環境直接使用。
- node --test tests/api.after-restart.test.cjs：以現有 Demo Token 驗證重啟後的 API；會對測試 API 發送讀取與重播請求。

## 限制

此為可重複的舊資料卷升級與持久性回歸測試，**不是**正式環境備份、異地還原、零停機遷移或多使用者安全驗收。M0 Demo Token 仍不能對外提供正式服務。
