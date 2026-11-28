# M0 前景自動重試同步

## 功能
- 預設關閉；使用者在首頁手動啟用。
- 只有使用者已儲存 API URL 和 Demo Token 時，才向 API 傳送排隊網址。
- 在 App 首次開啟、返回前景及保持前景每 60 秒嘗試同步；不承諾作業系統背景同步。
- 手動與自動的同步共用 single-flight promise，避免同一 JS 程序同時對 SQLite/HTTP 重複執行。
- 離線時不刪除 SQLite 收藏；下次執行會繼續重試。後端仍使用 owner+canonicalUrl 去重。
- 憑證由 SecureStore 保管，UI 不顯示；正式版需以 OIDC/session 取代 Demo Token。

## 仍待驗證
1. Android 與 iPhone 真機驗證離線寫入、關閉重啟及復網同步。
2. App 在前景持續執行時，是否能在最多 60 秒內重試成功。
3. 權限失效時是否應停止定期自動重試，以及更細緻的錯誤類型和退避政策。
4. 真正的背景執行與網路狀態事件監控未實作。

這些功能不等同 M0 真機驗收通過。
