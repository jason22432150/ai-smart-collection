# M0 Bookmark Request ID 冪等性與 PostgreSQL 升級

## 契約

- `POST /api/v1/bookmarks` 可傳入非空的 `clientRequestId`（最長 128 字元）。保留舊客戶端不帶欄位的相容路徑，仍以 `(owner_id, canonical_url)` 去重。
- 有 request ID 時，後端在 PostgreSQL 交易與 `(owner_id,client_request_id)` PRIMARY KEY 下保存請求與書籤 ID 的對應。相同 request ID + 相同正規化 URL 回傳原 ID、`alreadySaved: true`。
- 相同 request ID + **不同 URL** 明確回傳 409，並且不寫入另一個 URL。
- 同一 owner / request ID 的併發重送以 PostgreSQL transaction advisory lock 序列化，持久性由唯一鍵保證；不同 request IDs 可以指向同一既有 canonical URL。
- 此為 Demo Owner PoC。正式版應從已驗證 Session 取得 owner ID，不能接受前端任意傳入的 owner ID。

## 既有資料卷 Migration

`docker-entrypoint-initdb.d` 僅在空白 PostgreSQL volume 執行。新增 `migrate` Compose 一次性服務，不會刪除或重建 PostgreSQL volume。每次 `docker compose up` 時它會以 `psql -v ON_ERROR_STOP=1` 執行可重複的 `apps/api/db/002_bookmark_requests.sql`，成功後 API 才啟動。

本機指令：

- `docker compose --env-file .env -f infra/compose.yaml up -d --build`：建立或更新 API／資料庫，確保 idempotency migration 成功才開啟 API。對已存在 volume **不執行 `down -v`**，避免資料遺失。
- `docker compose --env-file .env -f infra/compose.yaml ps -a`：確認 `migrate` 為 `Exited (0)` 且 API 已啟動。
- `node --test tests/api.integration.test.cjs`：對本機開發 API 驗證同 ID 重送、跨 URL 衝突、併發與 Legacy URL 去重。測試會寫入測試書籤，請勿對正式環境執行。

此 Migration 不加入正式身份系統，Demo Token 與 Demo Owner 仍不可用於正式公網部署。

## 回滾

程式回滾舊版可以保留新表，不影響舊 `bookmarks` 的原始唯一鍵。刪除 `bookmark_ingest_requests` 會遺失請求 ID 的重送記憶，因此**不要在未備份前 DROP TABLE**。正式的資料備份與升級演練仍須完成。
