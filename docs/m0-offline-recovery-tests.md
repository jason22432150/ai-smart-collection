# M0 離線同步恢復：CI 自動驗證

本次將佇列處理抽出為 apps/mobile/src/sync-queue.ts，Expo SQLite 只負責儲存適配；Node 22 可以直接執行相同核心程式的單元測試。

測試項目：斷網重試、單一失敗不阻塞其他收藏、SQLite 寫入成功後才記錄同步完成、SQLite 寫入失敗不誤判成 HTTP 失敗、錯誤狀態保存失敗時保留 QUEUED、空的遠端 ID 拒絕標記成功。

執行 npm run test:unit 的原因：檢查收藏可靠性且不需要真機或伺服器；不會修改任何真實使用者資料。

仍待真機測試：完全關閉並重啟 App 後 SQLite 是否保留、系統分享接收、復網後 PostgreSQL 同步、開啟原始網址。CI 單元測試不是 M0 真機 E2E 驗收。
